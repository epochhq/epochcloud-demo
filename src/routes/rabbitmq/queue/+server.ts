import type { RequestHandler } from './$types';
import { json } from '#lib/server/http.js';
import { getQueueInfo } from '#lib/server/rabbitmq.js';

export const GET: RequestHandler = async () => {
	try {
		const { messageCount, consumerCount } = await getQueueInfo();
		return json({ success: true, messageCount, consumerCount });
	} catch {
		return json({ success: false, error: 'the broker did not answer for the queue' }, 502);
	}
};
