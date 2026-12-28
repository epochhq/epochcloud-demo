import { once } from 'node:events';
import { createRequire } from 'node:module';
import net from 'node:net';
import { dirname, join } from 'node:path';

// A small AMQP broker on a loopback port. It answers what amqplib sends as
// RabbitMQ does, and a test can replace any answer, so the app's client and the
// real amqplib are tested together against a broker that misbehaves. The frames
// are read and written with amqplib's own codec, which its package does not export.
/** A method has an id and fields, the header of a message a size as well, and its body only content. */
interface Frame {
	id?: number;
	fields?: Fields;
	size?: number;
	content?: Buffer;
}
interface Fields {
	queue?: string;
	passive?: boolean;
	exclusive?: boolean;
	routingKey?: string;
	arguments?: Record<string, unknown>;
}
const require = createRequire(import.meta.url);
const lib = join(dirname(require.resolve('amqplib')), 'lib');
const defs = require(join(lib, 'defs.js')) as Record<string, number> & { encodeMethod(id: number, channel: number, fields: object): Buffer } & {
	encodeProperties(id: number, channel: number, size: number, fields: object): Buffer;
};
const { parseFrame, decodeFrame, makeBodyFrame } = require(join(lib, 'frame.js')) as {
	parseFrame(this: void, bytes: Buffer): { rest: Buffer } | false;
	decodeFrame(this: void, frame: object): Frame;
	makeBodyFrame(this: void, channel: number, payload: Buffer): Buffer;
};
const names = new Map(Object.entries(defs).flatMap(([name, id]) => (typeof id === 'number' ? [[id, name] as const] : [])));

const method = (name: string, fields: object = {}, channel = 0): Buffer => defs.encodeMethod(defs[name]!, channel, fields);

/** RabbitMQ's own words when it shuts down. */
export const connectionClose = (replyCode = 320, replyText = 'CONNECTION_FORCED'): Buffer =>
	method('ConnectionClose', { replyCode, replyText, classId: 0, methodId: 0 });

/** Closes the channel and leaves the connection up. */
export const channelClose = (replyCode = 404, replyText = 'NOT_FOUND', classId = 50, methodId = 10): Buffer =>
	method('ChannelClose', { replyCode, replyText, classId, methodId }, 1);
/** Cancels the consumer, as RabbitMQ does when the queue is deleted; the channel stays open. */
export const cancel = (): Buffer => method('BasicCancel', { consumerTag: 'c', nowait: true }, 1);
export const queueOk = (queue = 'q', messageCount = 0, consumerCount = 0): Buffer => method('QueueDeclareOk', { queue, messageCount, consumerCount }, 1);
export const getEmpty = (): Buffer => method('BasicGetEmpty', { clusterId: '' }, 1);
export const consumeOk = (): Buffer => method('BasicConsumeOk', { consumerTag: 'c' }, 1);
export const delivery = (content: string): Buffer => {
	const body = Buffer.from(content);
	return Buffer.concat([
		method('BasicDeliver', { consumerTag: 'c', deliveryTag: 1, redelivered: false, exchange: '', routingKey: 'q' }, 1),
		defs.encodeProperties(defs.BasicProperties!, 1, body.length, {}),
		makeBodyFrame(1, body)
	]);
};

export interface BrokerConnection {
	socket: net.Socket;
	/** The methods the client sent, in order; a message counts as one once its content is there. */
	received: string[];
	/** Where each message the client sent went, and what it said. */
	published: { queue: string; content: string }[];
	/** The exclusive queues the client declared, gone with the connection as RabbitMQ deletes them, and what they hold. */
	queues: Map<string, { maxLength: number; messages: Buffer[] }>;
}

/** Returns true when it has dealt with the method, and the broker then sends nothing. */
export type Script = (connection: BrokerConnection, received: string, index: number) => boolean | undefined;

export class Broker {
	connections: BrokerConnection[] = [];
	queueExists = true;
	/** False refuses every message as RabbitMQ does without the write permission; it still answers a queue lookup. */
	mayPublish = true;
	script: Script = () => undefined;
	port = 0;
	#server: net.Server | undefined;

	/** Starts listening; a broker that was stopped comes back on its own port. */
	async start(): Promise<void> {
		this.#server = net.createServer((socket) => this.#serve(socket));
		this.#server.listen(this.port, '127.0.0.1');
		await once(this.#server, 'listening');
		this.port = (this.#server.address() as net.AddressInfo).port;
	}

	/** Refuses new connections and drops the open ones. */
	async stop(): Promise<void> {
		const server = this.#server;
		if (!server) return;
		this.#server = undefined;
		const closed = once(server, 'close');
		server.close();
		for (const { socket } of this.connections) socket.destroy();
		await closed;
	}

	#serve(socket: net.Socket): void {
		const connection: BrokerConnection = { socket, received: [], published: [], queues: new Map() };
		const index = this.connections.push(connection) - 1;
		let bytes: Buffer = Buffer.alloc(0);
		let greeted = false;
		// The message under way: its content comes in frames of its own, after the method.
		let message: { fields: Fields; missing: number; content: Buffer[] } | undefined;
		socket.on('error', () => {});
		socket.on('data', (data) => {
			bytes = Buffer.concat([bytes, data as Buffer]);
			if (!greeted) {
				if (bytes.length < 8) return;
				greeted = true;
				bytes = bytes.subarray(8);
				this.#handle(connection, 'ProtocolHeader', index, {});
			}
			for (let frame = parseFrame(bytes); frame; frame = parseFrame(bytes)) {
				bytes = frame.rest;
				const { id, fields = {}, size, content } = decodeFrame(frame);
				const name = names.get(id ?? -1);
				if (name === 'BasicPublish') message = { fields, missing: 0, content: [] };
				else if (message && size !== undefined) message.missing = size;
				else if (message && content) {
					message.content.push(content);
					message.missing -= content.length;
					if (message.missing > 0) continue;
					this.#handle(connection, 'BasicPublish', index, message.fields, Buffer.concat(message.content));
					message = undefined;
				} else if (name) this.#handle(connection, name, index, fields);
			}
		});
	}

	#handle(connection: BrokerConnection, name: string, index: number, fields: Fields, content?: Buffer): void {
		connection.received.push(name);
		if (content) connection.published.push({ queue: fields.routingKey ?? '', content: content.toString() });
		if (this.script(connection, name, index)) return;
		const answer = this.#answer(connection, name, fields, content);
		if (answer) connection.socket.write(answer);
		if (name === 'ConnectionClose' || name === 'ConnectionCloseOk') connection.socket.end();
	}

	#answer({ queues, published }: BrokerConnection, name: string, fields: Fields, content?: Buffer): Buffer | undefined {
		switch (name) {
			case 'ProtocolHeader':
				return method('ConnectionStart', {
					versionMajor: 0,
					versionMinor: 9,
					serverProperties: {},
					mechanisms: Buffer.from('PLAIN'),
					locales: Buffer.from('en_US')
				});
			case 'ConnectionStartOk':
				return method('ConnectionTune', { channelMax: 0, frameMax: 131072, heartbeat: 0 });
			case 'ConnectionOpen':
				return method('ConnectionOpenOk', { knownHosts: '' });
			case 'ConnectionClose':
				return method('ConnectionCloseOk');
			case 'ChannelClose':
				return method('ChannelCloseOk', {}, 1);
			case 'ChannelOpen':
				return method('ChannelOpenOk', { channelId: Buffer.alloc(0) }, 1);
			case 'ConfirmSelect':
				return method('ConfirmSelectOk', {}, 1);
			case 'QueueDeclare': {
				if (fields.passive) return this.queueExists ? queueOk() : channelClose();
				// RabbitMQ ends the connection over a transient queue that is not exclusive. A durable
				// one is refused here too: a queue of the app's own has to go with its connection.
				if (!fields.exclusive) return connectionClose(541, 'INTERNAL_ERROR');
				const queue = fields.queue || `amq.gen-${queues.size + 1}`;
				queues.set(queue, { maxLength: Number(fields.arguments?.['x-max-length'] ?? Infinity), messages: [] });
				return queueOk(queue);
			}
			case 'BasicPublish': {
				if (!this.mayPublish) return channelClose(403, 'ACCESS_REFUSED', 60, 40);
				const queue = queues.get(fields.routingKey ?? '');
				if (queue && content) queue.messages.push(content);
				if (queue && queue.messages.length > queue.maxLength) queue.messages.shift();
				return method('BasicAck', { deliveryTag: published.length, multiple: false }, 1);
			}
			case 'BasicGet': {
				const message = queues.get(fields.queue ?? '')?.messages.shift();
				if (!message) return getEmpty();
				return Buffer.concat([
					method('BasicGetOk', { deliveryTag: 1, redelivered: false, exchange: '', routingKey: fields.queue, messageCount: 0 }, 1),
					defs.encodeProperties(defs.BasicProperties!, 1, message.length, {}),
					makeBodyFrame(1, message)
				]);
			}
			case 'BasicConsume':
				return consumeOk();
			default:
				return undefined;
		}
	}
}
