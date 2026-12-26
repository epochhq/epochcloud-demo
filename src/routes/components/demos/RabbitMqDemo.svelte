<script lang="ts">
	import SignInGate from '#lib/components/SignInGate.svelte';
	import { act, form } from '#lib/check.js';
	import StatusRow from '#lib/components/StatusRow.svelte';

	let { enabled }: { enabled: boolean } = $props();

	let message = $state('');
	let batchCount = $state('5');
	let result = $state('');
	let resultOk = $state(false);
	let resultVisible = $state(false);

	async function publish() {
		const msg = message || undefined;
		const count = parseInt(batchCount) || 1;
		const results: string[] = [];

		for (let i = 0; i < count; i++) {
			const r = await act('/rabbitmq/publish', form(msg ? { message: msg + (count > 1 ? ` #${i + 1}` : '') } : {}));
			if (!r.ok) results.push(`#${i + 1}: ${r.detail}`);
		}

		if (results.length === 0) {
			result = `Published ${count} message${count > 1 ? 's' : ''}`;
			resultOk = true;
		} else {
			result = `Errors: ${results.join(', ')}`;
			resultOk = false;
		}
		resultVisible = true;
	}

	async function checkQueue() {
		const r = await act('/rabbitmq/queue');
		if (r.ok) {
			const { messageCount, consumerCount } = r.data!;
			result = `${messageCount} message${messageCount !== 1 ? 's' : ''} in queue, ${consumerCount} consumer${consumerCount !== 1 ? 's' : ''}`;
			resultOk = true;
		} else {
			result = r.detail;
			resultOk = false;
		}
		resultVisible = true;
	}
</script>

<div class="card">
	<div class="card-head">
		<h3>RabbitMQ</h3>
		<span class="card-tag">Message Queue</span>
	</div>
	<StatusRow id="rabbitmq" />
	{#if enabled}
		<SignInGate>
			<div class="form-cols">
				<div class="form-col">
					<span class="form-label">Publish</span>
					<div class="input-row">
						<span class="input-label">Message</span>
						<input
							type="text"
							bind:value={message}
							placeholder="optional"
							class="input"
						/>
					</div>
					<div class="input-row">
						<span class="input-label">Count</span>
						<input
							type="number"
							bind:value={batchCount}
							min="1"
							max="50"
							class="input input-sm"
							style="max-width:70px"
						/>
					</div>
					<button
						onclick={publish}
						class="btn btn-primary btn-sm w-full"
					>
						Publish
					</button>
				</div>
				<div class="form-col">
					<span class="form-label">Queue</span>
					<button
						onclick={checkQueue}
						class="btn btn-outline btn-sm w-full"
					>
						Check Queue
					</button>
				</div>
			</div>
			{#if resultVisible}
				<p class={['result', { ok: resultOk, err: !resultOk }]}>
					{result}
				</p>
			{/if}
		</SignInGate>
	{:else}
		<p class="disabled-msg">Not configured - RABBITMQ_HOST not set</p>
	{/if}
</div>
