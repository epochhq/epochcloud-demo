import type { RequestHandler } from './$types';
import { config } from '#lib/server/config.js';
import { unavailable } from '#lib/server/respond.js';
import { json } from '#lib/server/http.js';
import { topicFor, publish } from '#lib/server/ntfy.js';
import { claimCooldown } from '#lib/server/valkey.js';

const COOLDOWN_SECONDS = 30;

// One fixed notification to the signed-in user's own topic. Neither the topic
// nor the text comes from the request.
export const POST: RequestHandler = async ({ locals }) => {
	if (!config.ntfy.enabled) return unavailable('ntfy');
	// Publishing needs the token of the app's own ntfy user, which may write only
	// this app's topics. An environment without one (a preview) says so and does
	// nothing.
	if (!config.ntfy.token) {
		return json({ success: false, reason: 'unavailable', error: 'Unavailable: this environment has no ntfy token' }, 503);
	}
	const topic = topicFor(locals.session!.user.id);

	if (!(await claimCooldown(`ntfy:${locals.session!.user.id}`, COOLDOWN_SECONDS))) {
		return json({ success: false, error: `one notification per ${COOLDOWN_SECONDS} seconds`, retry_after_seconds: COOLDOWN_SECONDS }, 429);
	}
	try {
		await publish(topic, 'EpochCloud demo', 'This notification came from the EpochCloud demo.');
		return json({ success: true, topic });
	} catch {
		return json({ success: false, error: 'ntfy did not accept the message' }, 502);
	}
};
