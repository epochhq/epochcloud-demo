import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { Broker, getEmpty, queueOk } from './amqp-broker.js';

// The status check of the RabbitMQ card, with the real amqplib against a broker on
// loopback: a message has to go to the broker and come back, on a queue of the
// check's own. The tests wait for what the app logs and what the broker receives,
// and the app's time limits run on a fake clock, so a slow machine changes no result.
// The card's queue button is here too.

const { config, log, consumed } = vi.hoisted(() => ({
	config: {
		consumerMode: false,
		rabbitmq: { enabled: true, host: '127.0.0.1', port: 0, username: 'u', password: 'p', vhost: 'v', queue: 'q' }
	},
	log: vi.fn(),
	consumed: vi.fn()
}));

// The next connection follows a lost one without a delay. amqplib leaves the limit of
// the handshake to the socket, which no fake clock reaches: an hour keeps it out of a test.
vi.mock('#lib/limits.js', async (original) => ({
	...(await original<typeof import('../../src/lib/limits.js')>()),
	UPSTREAM_TIMEOUT_MS: 3_600_000,
	RECONNECT_INITIAL_MS: 0
}));
vi.mock('#lib/server/config.js', () => ({ config }));
vi.mock('#lib/server/logger.js', () => ({ log }));
vi.mock('#lib/server/metrics.js', () => ({
	rabbitConnected: { set: vi.fn() },
	rabbitMessagesPublished: { inc: vi.fn() },
	rabbitMessagesConsumed: { inc: consumed },
	rabbitPublishErrors: { inc: vi.fn() }
}));

// Loads amqplib before the first test. Each test imports the module again.
import '../../src/lib/server/rabbitmq.js';

/** The time one check may take. */
const CHECK_LIMIT_MS = 2_000;

let broker: Broker;
let rabbit: typeof import('../../src/lib/server/rabbitmq.js');

/** The app's next working connection. */
const nextConnection = () =>
	new Promise<void>((resolve) => {
		log.mockImplementation((_level: string, message: string) => {
			if (message === 'RabbitMQ connected') resolve();
			// amqplib sets the timer of the next attempt right after this message.
			if (message === 'RabbitMQ connection lost, recovering') void Promise.resolve().then(() => vi.advanceTimersByTime(0));
		});
	});
const connect = async () => {
	const connected = nextConnection();
	await rabbit.initRabbitMQ();
	await connected;
};
const check = async () => (await rabbit.getRabbitStatus()).connected;

beforeEach(async () => {
	vi.resetModules();
	consumed.mockClear();
	config.consumerMode = false;
	broker = new Broker();
	await broker.start();
	config.rabbitmq.port = broker.port;
	rabbit = await import('../../src/lib/server/rabbitmq.js');
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(async () => {
	void rabbit.closeRabbit();
	await broker.stop();
	vi.useRealTimers();
});

it('sends a message to a queue of its own and reads it back, and never uses the work queue', async () => {
	await connect();
	expect(await rabbit.getRabbitStatus()).toEqual({ connected: true });
	const { published, queues } = broker.connections[0]!;
	expect(published).toHaveLength(1);
	expect([...queues.keys()]).toEqual([published[0]!.queue]);
	expect(published[0]!.queue).not.toBe('q');
	expect(queues.get(published[0]!.queue)?.messages).toEqual([]);
});

it('fails when the app may no longer publish, though the broker still answers for the queue, and recovers', async () => {
	await connect();
	broker.mayPublish = false;
	const again = nextConnection();
	expect(await check()).toBe(false);
	await again;
	broker.mayPublish = true;
	expect(await check()).toBe(true);
});

it('fails when the message does not come back, and recovers', async () => {
	await connect();
	broker.script = ({ socket }, received) => {
		if (received !== 'BasicGet') return;
		socket.write(getEmpty());
		return true;
	};
	expect(await check()).toBe(false);
	broker.script = () => undefined;
	expect(await check()).toBe(true);
});

it('fails when the work queue is gone', async () => {
	await connect();
	broker.queueExists = false;
	expect(await check()).toBe(false);
	broker.queueExists = true;
});

it('shares one message between checks that overlap, and keeps one queue for all of them', async () => {
	await connect();
	expect(await Promise.all([check(), check(), check()])).toEqual([true, true, true]);
	const { published, queues } = broker.connections[0]!;
	expect(published).toHaveLength(1);
	expect(await check()).toBe(true);
	expect(published).toHaveLength(2);
	expect(queues.size).toBe(1);
	expect([...queues.values()][0]?.messages).toEqual([]);
});

it('ends at its limit when the broker hangs, sends nothing more while it does, and recovers', async () => {
	await connect();
	const connection = broker.connections[0]!;
	const hangs = new Promise<void>((resolve) => {
		broker.script = (_connection, received) => {
			if (received !== 'BasicGet') return;
			resolve();
			return true;
		};
	});
	const first = check();
	await hangs;
	await vi.advanceTimersByTimeAsync(CHECK_LIMIT_MS);
	expect(await first).toBe(false);
	const second = check();
	await vi.advanceTimersByTimeAsync(CHECK_LIMIT_MS);
	expect(await second).toBe(false);
	expect(connection.published).toHaveLength(1);

	broker.script = () => undefined;
	const last = check();
	connection.socket.write(getEmpty());
	expect(await last).toBe(false);
	expect(await check()).toBe(true);
	expect(connection.published).toHaveLength(2);
	expect([...connection.queues.values()].map(({ messages }) => messages)).toEqual([[]]);
});

it('fails at once when the connection drops under it, and works on the next one with a new queue', async () => {
	await connect();
	broker.script = ({ socket }, received) => {
		if (received !== 'BasicPublish') return;
		socket.destroy();
		return true;
	};
	const again = nextConnection();
	expect(await check()).toBe(false);
	broker.script = () => undefined;
	await again;
	expect(await check()).toBe(true);
	expect(broker.connections).toHaveLength(2);
	expect(broker.connections[1]?.queues.size).toBe(1);
	expect(broker.connections[1]?.published).toHaveLength(1);
});

it('works beside the consumer, which does not get the message', async () => {
	config.consumerMode = true;
	await connect();
	expect(await check()).toBe(true);
	expect(rabbit.isConsuming()).toBe(true);
	expect(consumed).not.toHaveBeenCalled();
	expect(broker.connections[0]?.received).not.toContain('BasicAck');
});

it('answers the queue button with what waits in the work queue and who consumes it, and sends no message', async () => {
	const { GET } = await import('../../src/routes/rabbitmq/queue/+server.js');
	const unreachable = await GET({} as never);
	expect(unreachable.status).toBe(502);
	expect(await unreachable.json()).toMatchObject({ success: false });

	await connect();
	broker.script = ({ socket }, received) => {
		if (received !== 'QueueDeclare') return;
		socket.write(queueOk('q', 3, 1));
		return true;
	};
	const answer = await GET({} as never);
	expect(answer.status).toBe(200);
	expect(await answer.json()).toEqual({ success: true, messageCount: 3, consumerCount: 1, timestamp: expect.any(String) });
	expect(broker.connections[0]?.published).toEqual([]);
});
