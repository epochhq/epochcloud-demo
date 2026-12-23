import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';

// The app's mail client, its config and the real nodemailer, against a relay on a
// loopback port. The relay offers a login and also takes a mail without one, so
// what the tests see is what the app chose to send.

const { relay } = vi.hoisted(() => ({ relay: { port: 0, commands: [] as string[] } }));

vi.mock('$app/env/private', async () => {
	const { variables } = await import('../../src/env.js');
	const unset = Object.fromEntries(Object.keys(variables).map((name) => [name, '']));
	return { ...unset, SMTP_HOST: '127.0.0.1', SMTP_PORT: String(relay.port), SMTP_FROM: 'noreply-shop@example.test' };
});
vi.mock('#lib/server/logger.js', () => ({ log: vi.fn() }));

const server = net
	.createServer((socket) => {
		let message = false;
		const answer = (line: string) => {
			if (message) {
				message = line !== '.';
				return message ? '' : '250 queued\r\n';
			}
			if (/^(AUTH|MAIL) /.test(line)) relay.commands.push(line);
			if (line.startsWith('EHLO')) return '250-relay.test\r\n250 AUTH PLAIN\r\n';
			if (line.startsWith('AUTH')) return '235 welcome\r\n';
			message = line === 'DATA';
			return message ? '354 go on\r\n' : '250 ok\r\n';
		};
		createInterface({ input: socket }).on('line', (line) => socket.write(answer(line)));
		socket.on('error', () => {}).write('220 relay.test ESMTP\r\n');
	})
	.listen(0, '127.0.0.1');
await once(server, 'listening');
relay.port = (server.address() as net.AddressInfo).port;

const LOGIN = { SMTP_USERNAME: 'shop', SMTP_PASSWORD: 'fixture-password' };
const AUTH = `AUTH PLAIN ${Buffer.from('\0shop\0fixture-password').toString('base64')}`;
const MAIL = 'MAIL FROM:<noreply-shop@example.test>';

let directory: string;

/** The mail client of an app whose Secret holds these keys; the charts name a file for both. */
async function start(mounted: Partial<typeof LOGIN>) {
	for (const [name, value] of Object.entries(mounted)) writeFileSync(join(directory, name), `${value}\n`);
	for (const name of Object.keys(LOGIN)) vi.stubEnv(`${name}_FILE`, join(directory, name));
	vi.resetModules();
	const smtp = await import('../../src/lib/server/smtp.js');
	smtp.initSmtp();
	return smtp;
}

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), 'demo-smtp-'));
	relay.commands = [];
});

afterEach(() => {
	rmSync(directory, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

afterAll(() => void server.close());

it('logs in with the mounted name and password, for the check and for a mail', async () => {
	const smtp = await start(LOGIN);
	await smtp.verifySmtp();
	expect(relay.commands).toEqual([AUTH]);
	await smtp.sendEmail('user@example.test');
	expect(relay.commands).toEqual([AUTH, AUTH, MAIL]);
});

it('sends without a login when it has none', async () => {
	const smtp = await start({});
	await smtp.verifySmtp();
	await smtp.sendEmail('user@example.test');
	expect(relay.commands).toEqual([MAIL]);
});

it.each([{ SMTP_USERNAME: 'shop' }, { SMTP_PASSWORD: 'fixture-password' }])('fails the check and the mail with half a login: %o', async (half) => {
	const smtp = await start(half);
	await expect(smtp.verifySmtp()).rejects.toThrow('Missing credentials');
	await expect(smtp.sendEmail('user@example.test')).rejects.toThrow('Missing credentials');
	expect(relay.commands).toEqual([]);
});
