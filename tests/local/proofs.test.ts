import { expect, it, vi } from 'vite-plus/test';

vi.mock('$app/env/private', () => ({ PROMETHEUS_URL: 'http://prom.test' }));
const config = vi.hoisted(() => ({ podNamespace: '', entrypointUrl: '' }));
vi.mock('#lib/server/config.js', () => ({ config }));

import { PROOFS, evaluateProofs, judge } from '../../src/lib/server/proofs.js';
import { namespaceFrom } from '../../src/lib/server/namespace.js';

// The Prometheus and Linkerd tabs show these queries' answers. No proof can be
// written without the namespace matcher, and the three request proofs leave the
// kubelet's health probes out.

it('limits every proof query to the namespace', () => {
	for (const proof of PROOFS) expect(proof.query, proof.id).toMatch(/\{NS|NSNAME/);
});

it('leaves kubelet health probes out of the request, error-share and latency proofs', () => {
	for (const id of ['requests', 'error-share', 'p95']) expect(PROOFS.find((proof) => proof.id === id)?.query, id).toContain('/health');
});

it("names the app's own probe in the entrypoint count only where the app sends one", async () => {
	const title = async (entrypointUrl: string) => {
		config.entrypointUrl = entrypointUrl;
		vi.resetModules();
		const fresh = await import('../../src/lib/server/proofs.js');
		return fresh.PROOFS.find((proof) => proof.id === 'entrypoint-requests')?.title;
	};
	expect(await title('https://demo-dev.test')).toBe("Requests that came through the entrypoint in the last 10 minutes (the app's own health probe included)");
	expect(await title('')).toBe('Requests that came through the entrypoint in the last 10 minutes');
});

it('substitutes the namespace matcher and the service name exactly, and refuses a namespace that could end the quote', async () => {
	const queries: string[] = [];
	vi.stubGlobal('fetch', async (url: string) => {
		queries.push(decodeURIComponent(new globalThis.URL(url).searchParams.get('query') ?? ''));
		return Response.json({ status: 'success', data: { result: [{ metric: { pod: 'a' }, value: [0, '5'] }] } });
	});
	await evaluateProofs('epochcloud-demo-dev');
	expect(queries.length).toBe(PROOFS.length);
	const service = 'exported_service=~"epochcloud-demo-dev-epochcloud-demo(-canary)?-80@kubernetescrd"';
	PROOFS.forEach((proof, i) => {
		const query = queries[i] ?? '';
		expect(query, proof.id).not.toMatch(/NSNAME|\{NS|NS\}/);
		if (proof.query.includes('exported_service=')) {
			// every occurrence is the full service name with the namespace in it
			expect(query, proof.id).toContain(service);
			expect(query.split(service).length - 1, proof.id).toBe(proof.query.split('exported_service=').length - 1);
		} else if (proof.query.includes('NSNAME')) {
			// the destination namespace of Traefik's own outbound series
			expect(query, proof.id).toContain('dst_namespace="epochcloud-demo-dev"');
		} else {
			expect(query, proof.id).toContain('{namespace="epochcloud-demo-dev"');
		}
	});
	await expect(evaluateProofs('x"} or vector(1) #')).rejects.toThrow('invalid namespace');
});

it('judges a value against the healthy range, and no data is not healthy', () => {
	const proof = PROOFS.find((p) => p.id === 'error-share')!;
	expect(judge(proof, 0.01)).toBe('ok');
	expect(judge(proof, 0.2)).toBe('failed');
	expect(judge(proof, null)).toBe('nodata');
	expect(judge(proof, Number.NaN)).toBe('nodata');
	expect(
		judge(
			PROOFS.find((p) => p.id === 'demo-counter')!,
			3
		)
	).toBe('info');
});

it('reads No data, never Failed, on a row that counts traffic when nothing came', async () => {
	const answer = (value: number | null) => async () =>
		Response.json({ status: 'success', data: { result: value === null ? [] : [{ metric: {}, value: [0, String(value)] }] } });
	const traffic = PROOFS.filter((proof) => proof.traffic).map((proof) => proof.id);
	expect(traffic).toEqual(['requests', 'entrypoint-requests', 'mtls-traefik']);
	for (const value of [0, null]) {
		vi.stubGlobal('fetch', answer(value));
		const proofs = await evaluateProofs('epochcloud-demo-dev');
		for (const id of traffic)
			expect(
				proofs.find((proof) => proof.id === id),
				`${id} = ${value}`
			).toMatchObject({ answered: true, state: 'nodata' });
	}
	vi.stubGlobal('fetch', answer(3));
	const proofs = await evaluateProofs('epochcloud-demo-dev');
	for (const id of traffic) expect(proofs.find((proof) => proof.id === id)?.state, id).toBe('ok');
});

it('reads the Traefik plaintext row as ok at 0 and Failed above 0, and the mTLS row as No data at 0', async () => {
	const answer = (plaintext: number) => async (url: string) => {
		const q = decodeURIComponent(new globalThis.URL(url).searchParams.get('query') ?? '');
		const value = q.includes('tls!="true"') ? plaintext : 0;
		return Response.json({ status: 'success', data: { result: [{ metric: {}, value: [0, String(value)] }] } });
	};
	for (const [plaintext, state] of [
		[0, 'ok'],
		[1, 'failed'],
		[7, 'failed']
	] as const) {
		vi.stubGlobal('fetch', answer(plaintext));
		const proofs = await evaluateProofs('epochcloud-demo-dev', 'linkerd');
		expect(
			proofs.find((proof) => proof.id === 'plaintext-traefik'),
			`plaintext ${plaintext}`
		).toMatchObject({ answered: true, state });
		expect(proofs.find((proof) => proof.id === 'mtls-traefik')?.state).toBe('nodata');
	}
});

it('tells a query that answered with no data from one that failed', async () => {
	vi.stubGlobal('fetch', async (url: string) => {
		const q = decodeURIComponent(new globalThis.URL(url).searchParams.get('query') ?? '');
		if (q.includes('kube_pod_container_status_restarts_total')) throw new Error('refused');
		return Response.json({ status: 'success', data: { result: [] } });
	});
	const proofs = await evaluateProofs('epochcloud-demo-dev');
	const restarts = proofs.find((proof) => proof.id === 'restarts')!;
	expect(restarts).toMatchObject({ answered: false, state: 'failed' });
	const requests = proofs.find((proof) => proof.id === 'requests')!;
	expect(requests).toMatchObject({ answered: true, value: null, state: 'nodata' });
	expect(proofs.filter((proof) => proof.answered).length).toBe(PROOFS.length - 1);
});

it('takes the namespace from the environment, else from the pod DNS search path', () => {
	expect(namespaceFrom('given', '')).toBe('given');
	expect(namespaceFrom('', 'nameserver 10.0.0.10\nsearch epochcloud-demo-dev.svc.cluster.local svc.cluster.local cluster.local\n')).toBe('epochcloud-demo-dev');
	expect(namespaceFrom('', 'search example.com\n')).toBe('');
});
