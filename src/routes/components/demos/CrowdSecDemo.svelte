<script lang="ts">
	import StatusRow from '#lib/components/StatusRow.svelte';
</script>

<div class="card">
	<div class="card-head">
		<h3>CrowdSec</h3>
		<span class="card-tag">Threat Intel</span>
	</div>
	<StatusRow id="crowdsec" />
	<p class="card-desc">Prometheus reports active blocks from the community list and this cluster's own decisions.</p>
</div>
