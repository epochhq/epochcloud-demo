import { trace } from '@opentelemetry/api';
import { afterEach, expect, it, vi } from 'vite-plus/test';

const { log } = vi.hoisted(() => ({ log: vi.fn() }));
vi.mock('#lib/server/logger.js', () => ({ log }));

// The adapter announces the shutdown as an event and waits for no listener, so a
// listener that rejects is an unhandled rejection. That ends the process at once
// with exit code 1 and cuts off any client still closing.

afterEach(() => {
	process.removeAllListeners('sveltekit:shutdown');
	vi.unstubAllEnvs();
});

it('stops cleanly and says so when the collector does not take the last spans', async () => {
	// Nothing listens on port 1, so the export is refused at once.
	vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', 'http://127.0.0.1:1');
	const { startTracing } = await import('../../src/lib/server/otel.js');
	startTracing();
	trace.getTracer('test').startSpan('waits for the next export').end();

	const listeners = process.listeners('sveltekit:shutdown');
	expect(listeners).toHaveLength(1);
	await Promise.all(listeners.map((listener): unknown => listener()));

	expect(log).toHaveBeenCalledExactlyOnceWith('warn', expect.stringContaining('last spans'), { error: expect.stringContaining('UNAVAILABLE') });
});
