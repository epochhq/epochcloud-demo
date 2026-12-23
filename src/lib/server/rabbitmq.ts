import amqplib, { type ChannelModel, type ConfirmChannel, type ConsumeMessage, type RecoveringChannelModel } from 'amqplib';
import { config } from './config.js';
import { PUBLISH_CONFIRM_MS, RECONNECT_INITIAL_MS, RECONNECT_MAX_MS, UPSTREAM_TIMEOUT_MS } from '../limits.js';
import { withDeadline } from './http.js';
import { log } from './logger.js';
import { rabbitConnected, rabbitMessagesPublished, rabbitMessagesConsumed, rabbitPublishErrors } from './metrics.js';

// The recovering connection: amqplib's opt-in recovery reconnects with a growing
// delay and runs `setup` after every successful connect.
let connection: RecoveringChannelModel | null = null;
// The channel of a connection whose setup finished, and null at all other times.
let channel: ConfirmChannel | null = null;
const PUBLISH_CONFIRM_TIMEOUT_MS = PUBLISH_CONFIRM_MS;
const BROKER_PROBE_TIMEOUT_MS = 2000;

const consumedMessages: Array<{ message: string; timestamp: string }> = [];
const MAX_CONSUMED = 10;

// amqplib waits for a reply as long as the connection lives, and a broker can keep
// the connection up without answering.
const answer = <T>(reply: Promise<T>): Promise<T> => withDeadline(reply, UPSTREAM_TIMEOUT_MS, 'the broker');

function getUrl(): string {
	const { host, port, username, password, vhost } = config.rabbitmq;
	const encodedVhost = encodeURIComponent(vhost);
	return `amqp://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}/${encodedVhost}`;
}

// Runs on every successful connection, the first and each recovery: it opens the
// confirm channel and, in consumer mode, subscribes on it. A consumer lives on
// its channel, so every new connection needs its own subscription. A throw here
// makes recovery try again after its delay.
async function setup(model: ChannelModel): Promise<void> {
	let ended = false;
	// Ends this connection once any part of it is gone: recovery watches only the
	// connection, and opens the next one when it closes or when setup throws. After
	// a throw amqplib closes the connection itself and waits for the broker to
	// confirm that, for minutes when the broker hangs: until enough heartbeats are
	// missed. It does not wait for a connection that is closing already, so the
	// close is sent from here.
	const end = (): void => {
		if (ended) return;
		ended = true;
		channel = null;
		rabbitConnected.set(0);
		// Rejects when the connection is closed or closing already.
		model.close().catch(() => {});
	};

	try {
		// Confirm channel: the broker acks every publish, so publishMessage
		// can distinguish delivered from dropped instead of fire-and-forget.
		const ch = await answer(model.createConfirmChannel());

		ch.on('error', (err) => {
			log('error', 'RabbitMQ channel error', { error: String(err) });
		});

		// A channel closes with its connection, and also on its own while the
		// connection stays up: a failed queue operation closes only the channel.
		ch.on('close', end);

		// checkQueue, not assertQueue: the queue is owned by the
		// rabbitmq.com Topology Operator (a Queue CR in the app's chart).
		// assertQueue would re-declare with default args (classic queue,
		// no x-queue-type) - when the operator's Queue is `type: quorum`
		// the type-mismatch fails the channel with PRECONDITION_FAILED.
		// checkQueue only verifies existence; the operator stays the
		// single source of truth for queue type / durability / args.
		await answer(ch.checkQueue(config.rabbitmq.queue));

		if (config.consumerMode) await startConsumer(ch, end);

		// The broker's last answer and the end of the channel or the consumer can arrive
		// together, and the end is handled first. amqplib watches only the connection
		// during setup, so report this one.
		if (ended) throw new Error('the channel or its consumer ended during setup');
		channel = ch;
		rabbitConnected.set(1);
		log('info', 'RabbitMQ connected', { host: config.rabbitmq.host });
	} catch (err) {
		end();
		throw err;
	}
}

export async function initRabbitMQ(): Promise<void> {
	if (!config.rabbitmq.enabled) {
		log('info', 'RabbitMQ disabled (RABBITMQ_HOST not set)');
		return;
	}
	const recovering = await amqplib.connect(getUrl(), {
		// Bounds the TCP connect and the AMQP handshake. amqplib sets no limit of its
		// own, and the mesh proxy accepts a connection for a broker that is not there.
		timeout: UPSTREAM_TIMEOUT_MS,
		recovery: {
			// Hands the object back before the first attempt, so that the listeners below
			// hear of that one and shutdown can stop recovery before any has succeeded.
			waitForConnect: false,
			initialDelay: RECONNECT_INITIAL_MS,
			maxDelay: RECONNECT_MAX_MS,
			factor: 2,
			setup
		}
	});
	connection = recovering;
	// Every attempt that gave no working connection: refused, timed out, login
	// denied, or a setup that threw.
	recovering.on('connect-failed', (err) => {
		log('error', 'RabbitMQ connect failed', { error: String(err) });
	});
	recovering.on('error', (err) => {
		log('error', 'RabbitMQ connection error', { error: String(err) });
	});
	recovering.on('disconnect', (err) => {
		log('warn', 'RabbitMQ connection lost, recovering', { error: String(err) });
	});
}

async function startConsumer(ch: ConfirmChannel, end: () => void): Promise<void> {
	const onMessage = (msg: ConsumeMessage | null): void => {
		if (!msg) {
			// RabbitMQ cancelled this consumer (its queue was deleted or
			// recreated). The channel stays open, so without a new connection
			// nothing would subscribe again.
			log('warn', 'RabbitMQ cancelled the consumer, reconnecting', { queue: config.rabbitmq.queue });
			end();
			return;
		}
		const content = msg.content.toString();
		consumedMessages.unshift({
			message: content,
			timestamp: new Date().toISOString()
		});
		if (consumedMessages.length > MAX_CONSUMED) {
			consumedMessages.pop();
		}
		rabbitMessagesConsumed.inc();
		// Acknowledge only after the message is recorded: a crash before this
		// line returns it to the queue instead of losing it.
		ch.ack(msg);
		log('info', 'RabbitMQ message consumed');
	};
	await answer(ch.consume(config.rabbitmq.queue, onMessage, { noAck: false, consumerTag: 'epochcloud-demo-consumer' }));
	log('info', 'RabbitMQ consumer started', { queue: config.rabbitmq.queue });
}

/** Whether this pod's consumer is subscribed: in consumer mode setup finishes only with a subscription. */
export function isConsuming(): boolean {
	return config.consumerMode && channel !== null;
}

export async function publishMessage(message: string): Promise<void> {
	const ch = channel;
	if (!ch) {
		throw new Error('RabbitMQ not connected');
	}

	try {
		// Resolve only on the broker's publish confirm; a nack, channel
		// death, or confirm timeout rejects so the caller sees the loss.
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(new Error(`publish confirm timed out after ${PUBLISH_CONFIRM_TIMEOUT_MS}ms`));
			}, PUBLISH_CONFIRM_TIMEOUT_MS);
			ch.sendToQueue(config.rabbitmq.queue, Buffer.from(message), { persistent: true }, (err) => {
				clearTimeout(timer);
				if (err) {
					reject(err instanceof Error ? err : new Error(String(err)));
				} else {
					resolve();
				}
			});
		});
		rabbitMessagesPublished.inc();
		log('info', 'RabbitMQ message published');
	} catch (err) {
		rabbitPublishErrors.inc();
		log('error', 'RabbitMQ publish failed', { error: String(err) });
		throw err;
	}
}

async function probeBroker(): Promise<boolean> {
	const ch = channel;
	if (!ch) return false;
	// checkQueue is a broker round-trip: it resolves only when the broker
	// answers, so it proves reachability rather than object existence.
	return new Promise<boolean>((resolve) => {
		const timer = setTimeout(() => resolve(false), BROKER_PROBE_TIMEOUT_MS);
		ch.checkQueue(config.rabbitmq.queue).then(
			() => {
				clearTimeout(timer);
				resolve(true);
			},
			() => {
				clearTimeout(timer);
				resolve(false);
			}
		);
	});
}

export async function getRabbitStatus() {
	return {
		connected: await probeBroker(),
		consumed_messages: [...consumedMessages]
	};
}

export async function getQueueInfo() {
	if (!channel) {
		throw new Error('RabbitMQ not connected');
	}
	const info = await answer(channel.checkQueue(config.rabbitmq.queue));
	return {
		messageCount: info.messageCount,
		consumerCount: info.consumerCount
	};
}

/**
 * Close the connection on shutdown so the broker sees a clean goodbye. Closing the
 * recovering connection also cancels its pending reconnect, so it stops recovery
 * even when no connection has succeeded yet.
 */
export async function closeRabbit(): Promise<void> {
	const conn = connection;
	connection = null;
	channel = null;
	await conn?.close();
}
