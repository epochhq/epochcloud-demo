import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';

// A pod that starts while PostgreSQL is away keeps trying in the background. The
// retries have to end with the pool, or a pod told to stop keeps running until
// the kubelet kills it.

const { connect, end } = vi.hoisted(() => ({ connect: vi.fn(), end: vi.fn(async () => {}) }));
vi.mock('pg', () => ({
	default: {
		Pool: class {
			connect = connect;
			end = end;
			on() {}
		}
	}
}));
vi.mock('#lib/server/config.js', () => ({ config: { environment: 'test', cnpg: { enabled: true, url: 'postgresql://db.test/app' } } }));
vi.mock('#lib/server/logger.js', () => ({ log: vi.fn() }));
vi.mock('#lib/server/metrics.js', () => ({ cnpgConnected: { set: vi.fn() }, cnpgOperations: { inc: vi.fn() }, cnpgErrors: { inc: vi.fn() } }));

const client = { query: vi.fn(async () => ({ rows: [] })), release: vi.fn() };
let cnpg: typeof import('../../src/lib/server/cnpg.js');

beforeEach(async () => {
	vi.useFakeTimers();
	vi.resetModules();
	connect.mockReset().mockRejectedValue(new Error('connect ECONNREFUSED'));
	end.mockClear();
	cnpg = await import('../../src/lib/server/cnpg.js');
});

afterEach(() => {
	vi.useRealTimers();
});

it('keeps trying with a growing delay until the database answers', async () => {
	await cnpg.initCnpg();
	expect(connect).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1_000);
	expect(connect).toHaveBeenCalledTimes(2);
	connect.mockResolvedValue(client);
	await vi.advanceTimersByTimeAsync(1_999);
	expect(connect).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(1);
	expect(connect).toHaveBeenCalledTimes(3);
	expect(vi.getTimerCount()).toBe(0);
});

it('leaves no retry behind when it is closed between two attempts', async () => {
	await cnpg.initCnpg();
	expect(vi.getTimerCount()).toBe(1);
	await cnpg.closeCnpg();
	expect(end).toHaveBeenCalledTimes(1);
	expect(vi.getTimerCount()).toBe(0);
});

it('leaves no retry behind when it is closed during an attempt', async () => {
	await cnpg.initCnpg();
	let fail = (_: Error): void => {};
	connect.mockReturnValue(new Promise((_, reject) => (fail = reject)));
	await vi.advanceTimersByTimeAsync(1_000);
	expect(connect).toHaveBeenCalledTimes(2);
	await cnpg.closeCnpg();
	fail(new Error('timeout exceeded when trying to connect'));
	await vi.advanceTimersByTimeAsync(60_000);
	expect(connect).toHaveBeenCalledTimes(2);
	expect(vi.getTimerCount()).toBe(0);
});
