import { SpanKind } from '@opentelemetry/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { Broker, cancel, channelClose, connectionClose, consumeOk, delivery, queueOk } from './amqp-broker.js';
import { recordSpans } from './record-spans.js';

// The app's RabbitMQ client and the real amqplib, against a broker that can
// misbehave. Whatever ends or stalls a connection, the client has to open the
// next one, and /health may answer 200 on a consumer only while it is subscribed.

// Short waits: a stalled step costs the first, and the next attempt follows
// within the last.
const { config, waits, log, gauge } = vi.hoisted(() => ({
	waits: { UPSTREAM_TIMEOUT_MS: 750, RECONNECT_INITIAL_MS: 20, RECONNECT_MAX_MS: 100 },
	config: {
		consumerMode: true,
		rabbitmq: { enabled: true, host: '127.0.0.1', port: 0, username: 'u', password: 'p', vhost: 'v', queue: 'q' }
	},
	log: vi.fn(),
	gauge: vi.fn()
}));

vi.mock('#lib/limits.js', async (original) => ({ ...(await original<typeof import('../../src/lib/limits.js')>()), ...waits }));
vi.mock('#lib/server/config.js', () => ({ config }));
vi.mock('#lib/server/logger.js', () => ({ log }));
vi.mock('#lib/server/metrics.js', () => ({
	rabbitConnected: { set: gauge },
	rabbitMessagesPublished: { inc: vi.fn() },
	rabbitMessagesConsumed: { inc: vi.fn() },
	rabbitPublishErrors: { inc: vi.fn() }
}));

// Loads amqplib before any test starts, so that a slow disk does not use up the
// time limit of the first one. Each test imports the modules again.
import '../../src/routes/health/+server.js';

let broker: Broker;
let rabbit: typeof import('../../src/lib/server/rabbitmq.js');
let health: () => Promise<number>;

beforeEach(async () => {
	vi.resetModules();
	log.mockClear();
	gauge.mockClear();
	config.consumerMode = true;
	broker = new Broker();
	await broker.start();
	config.rabbitmq.port = broker.port;
	rabbit = await import('../../src/lib/server/rabbitmq.js');
	const { GET } = await import('../../src/routes/health/+server.js');
	health = async () => (await GET({} as never)).status;
});

afterEach(async () => {
	// Not awaited: a broker that never confirms the close is one of the cases.
	void rabbit.closeRabbit();
	await broker.stop();
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 4_000, interval: 5 });
const failures = () => log.mock.calls.filter(([, message]) => message === 'RabbitMQ connect failed').map(([, , fields]) => String(fields.error));

/** Subscribed on connection `n`, counted from 0, and nothing connected after it. */
const subscribedOn = (n: number) =>
	until(async () => {
		expect(broker.connections).toHaveLength(n + 1);
		expect(broker.connections[n]?.received).toContain('BasicConsume');
		expect(rabbit.isConsuming()).toBe(true);
		expect(await health()).toBe(200);
		expect(gauge).toHaveBeenLastCalledWith(1);
	});

const notReady = () =>
	until(async () => {
		expect(rabbit.isConsuming()).toBe(false);
		expect(await health()).toBe(503);
		expect(gauge).toHaveBeenLastCalledWith(0);
	});

it('is ready once it has subscribed, and not before', async () => {
	expect(await health()).toBe(503);
	await rabbit.initRabbitMQ();
	expect(await health()).toBe(503);
	await subscribedOn(0);
	expect(failures()).toEqual([]);
});

it('keeps a web pod healthy without a subscription', async () => {
	config.consumerMode = false;
	expect(await health()).toBe(200);
	await rabbit.initRabbitMQ();
	await until(async () => expect((await rabbit.getRabbitStatus()).connected).toBe(true));
	expect(broker.connections[0]?.received).not.toContain('BasicConsume');
	expect(rabbit.isConsuming()).toBe(false);
	expect(await health()).toBe(200);
});

it('records a CONSUMER span for an acknowledged delivery, with no message content in its attributes', async () => {
	const capture = recordSpans();
	try {
		const connected = Promise.withResolvers<void>();
		gauge.mockImplementation((value: number) => {
			if (value === 1) connected.resolve();
		});
		const acknowledged = Promise.withResolvers<void>();
		broker.script = (_connection, received) => {
			if (received === 'BasicAck') acknowledged.resolve();
			return undefined;
		};
		await rabbit.initRabbitMQ();
		await connected.promise;
		broker.connections[0]!.socket.write(delivery('a demo message'));
		await acknowledged.promise;
		expect(capture.spans.map(({ name, kind, attributes }) => ({ name, kind, attributes }))).toEqual([
			{
				name: 'process q',
				kind: SpanKind.CONSUMER,
				attributes: { 'messaging.system': 'rabbitmq', 'messaging.destination.name': 'q', 'messaging.operation.type': 'process' }
			}
		]);
	} finally {
		gauge.mockReset();
		await capture.stop();
	}
});

describe('subscribes again', () => {
	it.each<[string, () => unknown]>([
		['the broker cancels the consumer and leaves the channel open', () => broker.connections[0]!.socket.write(cancel())],
		['the broker closes the channel and leaves the connection open', () => broker.connections[0]!.socket.write(channelClose())],
		['the broker closes the connection', () => broker.connections[0]!.socket.write(connectionClose())],
		['the connection drops', () => broker.connections[0]!.socket.destroy()]
	])('after %s', async (_what, happen) => {
		await rabbit.initRabbitMQ();
		await subscribedOn(0);
		happen();
		await subscribedOn(1);
	});

	it('once its queue exists again, and is not ready until then', async () => {
		await rabbit.initRabbitMQ();
		await subscribedOn(0);
		broker.queueExists = false;
		broker.connections[0]!.socket.write(cancel());
		await notReady();
		await until(() => expect(broker.connections.length).toBeGreaterThan(3));
		expect(await health()).toBe(503);
		broker.queueExists = true;
		await until(async () => expect(await health()).toBe(200));
	});

	it('after a connection that ends during setup, which must not end the process', async () => {
		broker.script = ({ socket }, received, index) => {
			if (index > 0 || received !== 'ChannelOpen') return;
			socket.destroy();
			return true;
		};
		await rabbit.initRabbitMQ();
		await subscribedOn(1);
	});
});

// The steps of a connection, each with a broker that stops answering there. The
// client gives up the handshake by dropping the socket. Later it says goodbye,
// and this broker never confirms that: it ends the socket, as one that dies does,
// or keeps it open until the next connection works.
describe('tries again when the broker stops answering', () => {
	it.each([
		['ProtocolHeader', 'hangs'],
		['ConnectionStartOk', 'hangs'],
		['ConnectionOpen', 'hangs'],
		['ChannelOpen', 'hangs'],
		['ConfirmSelect', 'hangs'],
		['QueueDeclare', 'hangs'],
		['QueueDeclare', 'dies'],
		['BasicConsume', 'hangs']
	])('at %s and %s', async (step, then) => {
		let stalled = false;
		broker.script = ({ socket }, received, index) => {
			if (index > 0) return;
			stalled ||= received === step;
			if (stalled && then === 'dies' && received === 'ConnectionClose') socket.end();
			return stalled;
		};
		await rabbit.initRabbitMQ();
		await subscribedOn(1);
		expect(failures()).toHaveLength(1);
		expect(failures()[0]).toMatch(/ETIMEDOUT|no answer from the broker within/);

		// The end of the connection it gave up must not count against the one that
		// works. The broker's socket is gone only once the client's has ended too.
		const { socket } = broker.connections[0]!;
		socket.end();
		await until(() => expect(socket.destroyed).toBe(true));
		await subscribedOn(1);
	});
});

// The client reads both in one go and handles the close before the code that
// waits for the answer runs.
describe('does not take a connection for working whose end came with the last answer', () => {
	const byConnection = 'CONNECTION-FORCED';
	const byChannel = 'the channel or its consumer ended during setup';
	it.each<[string, boolean, string, () => Buffer[], string]>([
		['web pod, connection closed', false, 'QueueDeclare', () => [queueOk(), connectionClose()], byConnection],
		['web pod, channel closed', false, 'QueueDeclare', () => [queueOk(), channelClose()], byChannel],
		['consumer, connection closed', true, 'BasicConsume', () => [consumeOk(), connectionClose()], byConnection],
		['consumer, channel closed', true, 'BasicConsume', () => [consumeOk(), channelClose()], byChannel],
		['consumer, cancelled', true, 'BasicConsume', () => [consumeOk(), cancel()], byChannel]
	])('%s', async (_what, consumerMode, step, frames, reason) => {
		config.consumerMode = consumerMode;
		broker.script = ({ socket }, received, index) => {
			if (index > 0 || received !== step) return;
			socket.write(Buffer.concat(frames()));
			return true;
		};
		await rabbit.initRabbitMQ();
		await until(async () => {
			expect(broker.connections).toHaveLength(2);
			expect((await rabbit.getRabbitStatus()).connected).toBe(true);
			expect(rabbit.isConsuming()).toBe(consumerMode);
		});
		expect(failures()).toEqual([expect.stringContaining(reason)]);
	});
});

describe('logs why an attempt failed', () => {
	it('when the broker is not there', async () => {
		await broker.stop();
		await rabbit.initRabbitMQ();
		await until(() => expect(failures().length).toBeGreaterThan(2));
		expect(failures()[0]).toContain('ECONNREFUSED');
	});

	it('when the broker refuses the login', async () => {
		broker.script = ({ socket }, received) => {
			if (received !== 'ConnectionStartOk') return;
			socket.write(connectionClose(403, 'ACCESS_REFUSED'));
			return true;
		};
		await rabbit.initRabbitMQ();
		await until(() => expect(failures().length).toBeGreaterThan(2));
		expect(failures()[0]).toContain('ACCESS_REFUSED');
	});

	it('when the queue is missing', async () => {
		broker.queueExists = false;
		await rabbit.initRabbitMQ();
		await until(() => expect(failures().length).toBeGreaterThan(2));
		expect(failures()[0]).toContain('NOT_FOUND');
	});
});

describe('on shutdown', () => {
	it('says goodbye to the broker and stays away', async () => {
		await rabbit.initRabbitMQ();
		await subscribedOn(0);
		await rabbit.closeRabbit();
		expect(broker.connections[0]?.received).toContain('ConnectionClose');
		expect(rabbit.isConsuming()).toBe(false);
		await pause(3 * waits.RECONNECT_MAX_MS);
		expect(broker.connections).toHaveLength(1);
	});

	it('stops trying to reach a broker that was never there', async () => {
		await broker.stop();
		await rabbit.initRabbitMQ();
		await until(() => expect(failures().length).toBeGreaterThan(1));
		await rabbit.closeRabbit();
		await broker.start();
		await pause(3 * waits.RECONNECT_MAX_MS);
		expect(broker.connections).toHaveLength(0);
	});

	it('stops trying while the setup keeps failing', async () => {
		broker.queueExists = false;
		await rabbit.initRabbitMQ();
		await until(() => expect(failures().length).toBeGreaterThan(1));
		await rabbit.closeRabbit();
		// An attempt that was under way when the shutdown came still ends.
		await pause(waits.UPSTREAM_TIMEOUT_MS);
		const attempts = broker.connections.length;
		broker.queueExists = true;
		await pause(3 * waits.RECONNECT_MAX_MS);
		expect(broker.connections).toHaveLength(attempts);
		expect(rabbit.isConsuming()).toBe(false);
	});
});
