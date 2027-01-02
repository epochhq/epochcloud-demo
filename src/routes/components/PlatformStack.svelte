<script lang="ts">
	const stackOnline = [
		'Proxmox VE + OpenTofu',
		'Talos Image Factory',
		'Ansible (Talos + bootstrap)',
		'Talos OS 1.15 + K8s 1.38',
		'tuppr (Talos upgrades)',
		'Karpenter',
		'Cilium + Hubble',
		'WireGuard Encryption',
		'ArgoCD',
		'OpenBao',
		'External Secrets Operator',
		'vault-config-operator (vault roles)',
		'SOPS + age',
		'helm-secrets',
		'Traefik + cert-manager + trust-manager',
		'Cloudflare Zero Trust',
		'Keycloak SSO',
		'Warpgate (SSH and Kubernetes admin gateway)',
		'oauth2-proxy',
		'Longhorn Storage',
		'CloudNativePG',
		'wait4x (database readiness)',
		'Harbor Registry',
		'Spegel (image mirror)',
		'Argo Workflows CI',
		'Argo Events',
		'Kyverno Policies',
		'Cosign Signing',
		'Kyverno verifyImages',
		'Fulcio (keyless signing CA)',
		'Rekor (signing transparency log)',
		'Tessera (Rekor v2 log storage)',
		'TUF (self-hosted trust root)',
		'TSA (RFC3161 timestamps)',
		'SLSA Build L3 Provenance',
		'Syft + Grype',
		'Semgrep + Trivy',
		'TruffleHog + OSV-Scanner',
		'Checkov + TFLint',
		'kubesec + kube-linter',
		'Polaris (K8s config)',
		'ansible-lint',
		'Pluto (deprecated APIs)',
		'Nova (outdated images)',
		'OWASP ZAP',
		'Headlamp',
		'Reloader',
		'Renovate',
		'ArgoCD Image Updater',
		'Kargo Promotions',
		'Argo Rollouts',
		'Linkerd mTLS',
		'Prometheus + AlertManager',
		'Node exporter (nodes + Proxmox host)',
		'metrics-server',
		'Grafana',
		'Gatus',
		'Alloy Collector',
		'Loki Logs',
		'Tempo Traces',
		'OpenTelemetry (OTLP)',
		'ntfy Notifications',
		'Goldilocks VPA',
		'HPA Autoscaling',
		'KEDA Scaling',
		'VPA Right-sizing',
		'KRR Analysis',
		'Velero Backups',
		'Velero UI',
		'SeaweedFS S3',
		'RabbitMQ',
		'Valkey Cache',
		'CrowdSec Threat Intel',
		'Beelzebub (Honeypot)',
		'Maddy SMTP',
		'BetterAuth + Hono',
		'Resend Email',
		'Knative Serving',
		'Knative Operator',
		'Rybbit Analytics',
		'ClickHouse (analytics store)',
		'GO Feature Flag',
		'Grafana Faro (Web Vitals)',
		'Falco Runtime',
		'Falcosidekick',
		'DefectDojo',
		'Loki Ruler (LogQL)',
		'LitmusChaos',
		'fail2ban (brute-force)',
		'Kanister (data-recovery drills)',
		'Buildah (image build)',
		'Squid (build egress proxy)',
		'Tilt Inner Loop',
		'Bun Runtime',
		'Nix Dev Shell',
		'Fastlane (iOS + Android)'
	];

	const stackReview: string[] = [];

	const stackPending: string[] = [];

	const total = stackOnline.length + stackReview.length + stackPending.length;
</script>

<section class="section">
	<div class="section-head">
		<h2 class="section-title">Platform Stack</h2>
		<span class="count-badge">{total}</span>
	</div>

	<div class="stack-groups">
		<div class="stack-group">
			<div class="stack-group-head">
				<span class="dot dot-online"></span>
				<span class="stack-group-label">Online</span>
				<span class="stack-group-count">{stackOnline.length}</span>
			</div>
			<div class="chip-grid">
				{#each stackOnline as item (item)}
					<span class="chip chip-online">{item}</span>
				{/each}
			</div>
		</div>

		<div class="stack-group">
			<div class="stack-group-head">
				<span class="dot dot-review"></span>
				<span class="stack-group-label">Under Review</span>
				<span class="stack-group-count">{stackReview.length}</span>
			</div>
			{#if stackReview.length > 0}
				<div class="chip-grid">
					{#each stackReview as item (item)}
						<span class="chip chip-review">{item}</span>
					{/each}
				</div>
			{:else}
				<p class="stack-empty">All components reviewed and promoted.</p>
			{/if}
		</div>

		<div class="stack-group">
			<div class="stack-group-head">
				<span class="dot dot-pending"></span>
				<span class="stack-group-label">Pending</span>
				<span class="stack-group-count">{stackPending.length}</span>
			</div>
			{#if stackPending.length > 0}
				<div class="chip-grid">
					{#each stackPending as item (item)}
						<span class="chip chip-pending">{item}</span>
					{/each}
				</div>
			{:else}
				<p class="stack-empty">Current infrastructure stack fully implemented and online.</p>
			{/if}
		</div>
	</div>
</section>

<style>
	.stack-groups {
		display: flex;
		flex-direction: column;
		gap: 1.25rem;
	}

	.stack-group {
		background: var(--card-bg);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		padding: 1rem 1.25rem;
	}

	.stack-group-head {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin-bottom: 0.75rem;
	}

	.stack-group-label {
		font-size: 0.8rem;
		font-weight: 600;
		color: var(--text);
	}

	.stack-group-count {
		font-size: 0.7rem;
		color: var(--muted-fg);
		margin-left: auto;
	}

	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		flex-shrink: 0;
	}

	.dot-online {
		background: var(--success);
		box-shadow: 0 0 6px rgba(34, 197, 94, 0.4);
	}

	.dot-review {
		background: var(--warning);
		box-shadow: 0 0 6px rgba(234, 179, 8, 0.4);
	}

	.dot-pending {
		background: var(--muted-fg);
	}

	.chip-grid {
		display: flex;
		flex-wrap: wrap;
		gap: 0.375rem;
	}

	.stack-empty {
		font-size: 0.75rem;
		color: var(--muted-fg);
		font-style: italic;
		margin: 0;
	}

	.chip {
		font-size: 0.75rem;
		padding: 0.25rem 0.625rem;
		border-radius: 9999px;
		border: 1px solid var(--border);
		color: var(--text-secondary);
		background: transparent;
		white-space: nowrap;
	}

	.chip-online {
		border-color: rgba(34, 197, 94, 0.2);
	}

	.chip-review {
		border-color: rgba(234, 179, 8, 0.2);
		color: var(--muted-fg);
	}

	.chip-pending {
		border-color: rgba(113, 113, 122, 0.3);
		color: var(--muted-fg);
	}
</style>
