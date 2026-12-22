import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vite-plus/test';

const { goodbye, initValkey, log } = vi.hoisted(() => ({
	goodbye: { rabbit: vi.fn(), valkey: vi.fn(), cnpg: vi.fn(), tracing: vi.fn() },
	initValkey: vi.fn(),
	log: vi.fn()
}));
vi.mock('#lib/server/config.js', () => ({ config: { consumerMode: false, rybbit: { enabled: false }, faro: { enabled: false } } }));
vi.mock('#lib/server/logger.js', () => ({ log }));
vi.mock('#lib/server/rabbitmq.js', () => ({ initRabbitMQ: vi.fn(), closeRabbit: goodbye.rabbit }));
vi.mock('#lib/server/valkey.js', () => ({ initValkey, closeValkey: goodbye.valkey }));
vi.mock('#lib/server/cnpg.js', () => ({ initCnpg: vi.fn(), closeCnpg: goodbye.cnpg }));
vi.mock('#lib/server/otel.js', () => ({ stopTracing: goodbye.tracing }));
vi.mock('#lib/server/defectdojo.js', () => ({ initDefectDojo: vi.fn() }));
vi.mock('#lib/server/smtp.js', () => ({ initSmtp: vi.fn() }));
vi.mock('#lib/server/checks.js', () => ({}));
vi.mock('#lib/server/snapshot.js', () => ({ startSnapshots: vi.fn() }));

import { handle } from '../../src/hooks.server.js';
import { SHUTDOWN_CLOSE_MS } from '../../src/lib/limits.js';

// Whatever a library leaves open would keep the process for as long as it lasts,
// so the process ends itself: after the last goodbye, or at the limit.

const exit = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);
const listeners = () => process.listeners('sveltekit:shutdown');
let whileConnecting: number;
let shutdown: () => unknown;

beforeAll(async () => {
	const valkey = Promise.withResolvers<void>();
	initValkey.mockReturnValue(valkey.promise);
	const url = new globalThis.URL('http://demo.test/metrics');
	const firstRequest = handle({ event: { url, request: new Request(url) }, resolve: () => new Response('ok') } as never);
	await vi.waitFor(() => expect(initValkey).toHaveBeenCalled());
	whileConnecting = listeners().length;
	valkey.resolve();
	await firstRequest;
	expect(listeners()).toHaveLength(1);
	shutdown = listeners()[0]!;
});
beforeEach(() => {
	vi.useFakeTimers();
	exit.mockClear();
	log.mockClear();
	for (const close of Object.values(goodbye)) close.mockReset().mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

// The adapter announces the shutdown once, and does not wait for a first request
// whose client has given up.
it('listens for the shutdown while the first request still waits for a server', () => {
	expect(whileConnecting).toBe(1);
});

it.each(Object.keys(goodbye) as (keyof typeof goodbye)[])('ends the process only once %s has said goodbye', async (last) => {
	const { promise, resolve } = Promise.withResolvers<void>();
	goodbye[last].mockReturnValue(promise);
	void shutdown();
	await vi.advanceTimersByTimeAsync(SHUTDOWN_CLOSE_MS - 1);
	expect(exit).not.toHaveBeenCalled();
	resolve();
	await vi.advanceTimersByTimeAsync(0);
	expect(exit).toHaveBeenCalledExactlyOnceWith(0);
	expect(log).not.toHaveBeenCalledWith('warn', expect.anything());
});

it('ends the process at the limit when a server never confirms the goodbye', async () => {
	goodbye.valkey.mockReturnValue(new Promise(() => {}));
	void shutdown();
	await vi.advanceTimersByTimeAsync(SHUTDOWN_CLOSE_MS);
	expect(exit).toHaveBeenCalledExactlyOnceWith(0);
	expect(log).toHaveBeenCalledExactlyOnceWith('warn', expect.stringContaining('did not close in time'));
});
