import { once } from 'node:events';
import { createRequire } from 'node:module';
import net from 'node:net';
import { dirname, join } from 'node:path';

// A small AMQP broker on a loopback port. It answers what amqplib sends as
// RabbitMQ does, and a test can replace any answer, so the app's client and the
// real amqplib are tested together against a broker that misbehaves. The frames
// are read and written with amqplib's own codec, which its package does not export.
const require = createRequire(import.meta.url);
const lib = join(dirname(require.resolve('amqplib')), 'lib');
const defs = require(join(lib, 'defs.js')) as Record<string, number> & { encodeMethod(id: number, channel: number, fields: object): Buffer };
const { parseFrame, decodeFrame } = require(join(lib, 'frame.js')) as {
	parseFrame(this: void, bytes: Buffer): { rest: Buffer } | false;
	decodeFrame(this: void, frame: object): { id?: number };
};
const names = new Map(Object.entries(defs).flatMap(([name, id]) => (typeof id === 'number' ? [[id, name] as const] : [])));

const method = (name: string, fields: object = {}, channel = 0): Buffer => defs.encodeMethod(defs[name]!, channel, fields);

/** RabbitMQ's own words when it shuts down. */
export const connectionClose = (replyCode = 320, replyText = 'CONNECTION_FORCED'): Buffer =>
	method('ConnectionClose', { replyCode, replyText, classId: 0, methodId: 0 });

/** Closes the channel and leaves the connection up. */
export const channelClose = (): Buffer => method('ChannelClose', { replyCode: 404, replyText: 'NOT_FOUND', classId: 50, methodId: 10 }, 1);
/** Cancels the consumer, as RabbitMQ does when the queue is deleted; the channel stays open. */
export const cancel = (): Buffer => method('BasicCancel', { consumerTag: 'c', nowait: true }, 1);
export const queueOk = (): Buffer => method('QueueDeclareOk', { queue: 'q', messageCount: 0, consumerCount: 0 }, 1);
export const consumeOk = (): Buffer => method('BasicConsumeOk', { consumerTag: 'c' }, 1);

export interface BrokerConnection {
	socket: net.Socket;
	/** The methods the client sent, in order. */
	received: string[];
}

/** Returns true when it has dealt with the method, and the broker then sends nothing. */
export type Script = (connection: BrokerConnection, received: string, index: number) => boolean | undefined;

export class Broker {
	connections: BrokerConnection[] = [];
	queueExists = true;
	script: Script = () => undefined;
	port = 0;
	#server: net.Server | undefined;

	/** Starts listening; a broker that was stopped comes back on its own port. */
	async start(): Promise<void> {
		this.#server = net.createServer((socket) => this.#serve(socket));
		this.#server.listen(this.port, '127.0.0.1');
		await once(this.#server, 'listening');
		this.port = (this.#server.address() as net.AddressInfo).port;
	}

	/** Refuses new connections and drops the open ones. */
	async stop(): Promise<void> {
		const server = this.#server;
		if (!server) return;
		this.#server = undefined;
		const closed = once(server, 'close');
		server.close();
		for (const { socket } of this.connections) socket.destroy();
		await closed;
	}

	#serve(socket: net.Socket): void {
		const connection: BrokerConnection = { socket, received: [] };
		const index = this.connections.push(connection) - 1;
		let bytes: Buffer = Buffer.alloc(0);
		let greeted = false;
		socket.on('error', () => {});
		socket.on('data', (data) => {
			bytes = Buffer.concat([bytes, data as Buffer]);
			if (!greeted) {
				if (bytes.length < 8) return;
				greeted = true;
				bytes = bytes.subarray(8);
				this.#handle(connection, 'ProtocolHeader', index);
			}
			for (let frame = parseFrame(bytes); frame; frame = parseFrame(bytes)) {
				bytes = frame.rest;
				const name = names.get(decodeFrame(frame).id ?? -1);
				if (name) this.#handle(connection, name, index);
			}
		});
	}

	#handle(connection: BrokerConnection, name: string, index: number): void {
		connection.received.push(name);
		if (this.script(connection, name, index)) return;
		const answer = this.#answer(name);
		if (answer) connection.socket.write(answer);
		if (name === 'ConnectionClose' || name === 'ConnectionCloseOk') connection.socket.end();
	}

	#answer(name: string): Buffer | undefined {
		switch (name) {
			case 'ProtocolHeader':
				return method('ConnectionStart', {
					versionMajor: 0,
					versionMinor: 9,
					serverProperties: {},
					mechanisms: Buffer.from('PLAIN'),
					locales: Buffer.from('en_US')
				});
			case 'ConnectionStartOk':
				return method('ConnectionTune', { channelMax: 0, frameMax: 131072, heartbeat: 0 });
			case 'ConnectionOpen':
				return method('ConnectionOpenOk', { knownHosts: '' });
			case 'ConnectionClose':
				return method('ConnectionCloseOk');
			case 'ChannelClose':
				return method('ChannelCloseOk', {}, 1);
			case 'ChannelOpen':
				return method('ChannelOpenOk', { channelId: Buffer.alloc(0) }, 1);
			case 'ConfirmSelect':
				return method('ConfirmSelectOk', {}, 1);
			case 'QueueDeclare':
				return this.queueExists ? queueOk() : channelClose();
			case 'BasicConsume':
				return consumeOk();
			default:
				return undefined;
		}
	}
}
