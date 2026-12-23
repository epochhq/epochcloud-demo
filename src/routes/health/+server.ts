import type { RequestHandler } from './$types';
import { config } from '#lib/server/config.js';
import { isConsuming } from '#lib/server/rabbitmq.js';

export const GET: RequestHandler = async () => {
	// A consumer pod exists to consume: one with no subscription (before its first
	// connection, or after the broker cancelled it) is not ready. Only a readiness
	// probe may follow this answer. The client subscribes again on its own, and a
	// restart would add the kubelet's back-off to that wait, so a consumer's
	// liveness probe reads /metrics, which answers whatever the broker does.
	const consumerIdle = config.consumerMode && !isConsuming();
	return new Response(
		JSON.stringify({
			status: consumerIdle ? 'unhealthy' : 'healthy',
			...(consumerIdle ? { reason: 'the consumer has no subscription' } : {}),
			timestamp: new Date().toISOString()
		}),
		{
			status: consumerIdle ? 503 : 200,
			headers: { 'Content-Type': 'application/json' }
		}
	);
};
