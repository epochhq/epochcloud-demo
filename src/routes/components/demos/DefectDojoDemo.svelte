<script lang="ts">
	import StatusRow from '#lib/components/StatusRow.svelte';

	let { domain }: { domain: string } = $props();
</script>

<div class="card">
	<div class="card-head">
		<h3>DefectDojo</h3>
		<span class="card-tag">Security</span>
	</div>
	<StatusRow id="defectdojo" />
	<p class="card-desc">Prometheus checks whether DefectDojo is reachable. Findings stay in the dashboard.</p>
	{#if domain}
		<a
			href="https://defectdojo.{domain}"
			target="_blank"
			rel="noopener"
			class="btn btn-ghost btn-sm w-full"
			style="margin-top:0.5rem"
		>
			Open Dashboard
		</a>
	{/if}
</div>
