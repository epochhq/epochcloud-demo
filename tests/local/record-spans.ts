import { context, logs, propagation, trace } from '@opentelemetry/api';
import { NodeSDK, type NodeSDKConfiguration } from '@opentelemetry/sdk-node';

type SpanProcessor = NonNullable<NodeSDKConfiguration['spanProcessors']>[number];
type FinishedSpan = Parameters<SpanProcessor['onEnd']>[0];

export function recordSpans() {
	const spans: FinishedSpan[] = [];
	const sdk = new NodeSDK({
		autoDetectResources: false,
		logRecordProcessors: [],
		metricReaders: [],
		spanProcessors: [
			{
				onStart() {},
				onEnd(span) {
					spans.push(span);
				},
				forceFlush: () => Promise.resolve(),
				shutdown: () => Promise.resolve()
			}
		]
	});
	sdk.start();
	return {
		spans,
		async stop() {
			await sdk.shutdown();
			trace.disable();
			propagation.disable();
			context.disable();
			logs.disable();
		}
	};
}
