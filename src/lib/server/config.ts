import * as env from '$app/env/private';
import { otelEndpoint } from './otel.js';
import { readSecret } from './secrets.js';

// Secret-backed values (sourced from Kubernetes Secrets by the chart) resolve
// once at module load via readSecret: the file named by `<NAME>_FILE` wins,
// the plain `<NAME>` env var is the fallback. Non-secret settings read env
// directly. Values that gate an `enabled` getter are hoisted so the getters
// share the same resolution.
const rabbitmqHost = readSecret('RABBITMQ_HOST') || '';
const valkeyHost = readSecret('VALKEY_HOST') || '';
const databaseUrl = readSecret('DATABASE_URL') || '';
const defectdojoToken = readSecret('DEFECTDOJO_TOKEN') || '';

export const config = {
	// Build info - stamped at `vite build` time via the `define` constants in
	// vite.config.ts (version from the VERSION file, commit from git, build
	// timestamp from the build moment). NOT injected via Docker --build-arg:
	// the buildah pipeline passes none, so the old PUBLIC_* env path always
	// read dev / unknown / unknown.
	version: __APP_VERSION__,
	commit: __APP_COMMIT__,
	buildTime: __APP_BUILD_TIME__,

	// Runtime
	environment: env.ENVIRONMENT || 'dev',
	port: parseInt(env.PORT || '3000'),
	hostname: env.HOSTNAME || 'unknown',
	// Set from the downward API; the resolver falls back to the pod's DNS
	// search domain (see namespace.ts).
	podNamespace: env.POD_NAMESPACE || '',
	startedAt: new Date().toISOString(),

	// Consumer mode
	consumerMode: env.CONSUMER_MODE === 'true',

	// OpenTelemetry - the endpoint the span exporter is wired to, parsed in
	// otel.ts. Empty means tracing is off for this process.
	otelEndpoint,

	// RabbitMQ
	rabbitmq: {
		host: rabbitmqHost,
		port: parseInt(readSecret('RABBITMQ_PORT') || '5672'),
		username: readSecret('RABBITMQ_USERNAME') || '',
		password: readSecret('RABBITMQ_PASSWORD') || '',
		vhost: readSecret('RABBITMQ_VHOST') || '/',
		queue: env.RABBITMQ_QUEUE || 'epochcloud-demo',
		get enabled() {
			return !!rabbitmqHost;
		}
	},

	// Valkey
	valkey: {
		host: valkeyHost,
		port: parseInt(readSecret('VALKEY_PORT') || '6379'),
		password: readSecret('VALKEY_PASSWORD') || '',
		// The platform gives each environment its own ACL user and a key prefix
		// that user may touch. Both stay empty without them: the client then
		// logs in as `default` with no prefix.
		username: readSecret('VALKEY_USERNAME') || '',
		keyPrefix: readSecret('VALKEY_KEY_PREFIX') || '',
		database: parseInt(readSecret('VALKEY_DATABASE') || '0'),
		get enabled() {
			return !!valkeyHost;
		}
	},

	// CNPG (CloudNative-PG / Postgres)
	// DATABASE_URL is the CNPG-generated `fqdn-uri` from the
	// `<cluster>-app` Secret (see kubernetes/apps/epochcloud-demo/base/
	// templates/cnpg-cluster.yaml). Includes user/pass/host/db/sslmode.
	cnpg: {
		url: databaseUrl,
		get enabled() {
			return !!databaseUrl;
		}
	},

	// DefectDojo
	defectdojo: {
		url: env.DEFECTDOJO_URL || '',
		token: defectdojoToken,
		// The product whose findings the page shows; other tenants' stay hidden.
		product: env.DEFECTDOJO_PRODUCT || 'epochcloud-demo',
		get enabled() {
			return !!(env.DEFECTDOJO_URL && defectdojoToken);
		}
	},

	// Rybbit analytics
	rybbit: {
		siteId: env.RYBBIT_SITE_ID || '',
		host: env.RYBBIT_HOST || '',
		get enabled() {
			return !!(env.RYBBIT_SITE_ID && env.RYBBIT_HOST);
		}
	},

	// SMTP (Maddy)
	smtp: {
		host: env.SMTP_HOST || '',
		port: parseInt(env.SMTP_PORT || '587'),
		from: env.SMTP_FROM || '',
		// The app's login, for a relay that offers one. The platform's port for products
		// takes no other sender from it than SMTP_FROM.
		username: readSecret('SMTP_USERNAME') || '',
		password: readSecret('SMTP_PASSWORD') || '',
		get enabled() {
			return !!(env.SMTP_HOST && env.SMTP_FROM);
		}
	},

	// BetterAuth
	betterauth: {
		url: env.BETTERAUTH_URL || '',
		get enabled() {
			return !!env.BETTERAUTH_URL;
		}
	},

	// GO Feature Flag relay proxy
	gofeatureflag: {
		url: env.GOFEATUREFLAG_URL || '',
		get enabled() {
			return !!env.GOFEATUREFLAG_URL;
		}
	},

	// ntfy push notifications
	ntfy: {
		url: env.NTFY_URL || '',
		// Access token of the app's own ntfy user.
		token: readSecret('NTFY_TOKEN') || '',
		// Every topic the app publishes to starts with this prefix. The app's
		// ntfy user is granted write access to exactly `<prefix>-*`.
		topicPrefix: env.NTFY_TOPIC_PREFIX || 'epochcloud-demo',
		get enabled() {
			return !!env.NTFY_URL;
		}
	},

	// Knative fibonacci service
	knative: {
		fibonacciUrl: env.KNATIVE_FIBONACCI_URL || '',
		get enabled() {
			return !!env.KNATIVE_FIBONACCI_URL;
		}
	},

	// CrowdSec LAPI
	crowdsec: {
		lapiUrl: env.CROWDSEC_LAPI_URL || '',
		bouncerKey: readSecret('CROWDSEC_BOUNCER_KEY') || '',
		get enabled() {
			return !!env.CROWDSEC_LAPI_URL;
		}
	},

	// The public address this environment is served at (https://<host>, no path).
	// The Linkerd check sends its own request to it; unset skips that request.
	entrypointUrl: env.ENTRYPOINT_URL || '',

	// Grafana Faro frontend observability
	faro: {
		// Where the collector accepts browser telemetry; unset disables the relay.
		receiverUrl: env.FARO_RECEIVER_URL || '',
		get enabled() {
			return env.FARO_ENABLED === 'true';
		}
	}
};
