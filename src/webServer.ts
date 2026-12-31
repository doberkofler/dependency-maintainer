import {randomBytes, timingSafeEqual} from 'node:crypto';
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {z} from 'zod';

import {errorMessage} from './config.js';
import {
	createDashboardService,
	DashboardError,
	type DashboardJob,
	type DashboardService,
	type DashboardServiceOptions,
	type DeferInput,
} from './dashboardService.js';
import {renderWebDashboard} from './webDashboard.js';

export type DashboardServerOptions = DashboardServiceOptions & {
	readonly port?: number;
};

export type DashboardServer = {
	readonly url: string;
	readonly port: number;
	readonly service: DashboardService;
	whenIdle: () => Promise<void>;
	close: () => Promise<void>;
};

const BODY_LIMIT = 1024 * 1024;
const refreshBody = z.strictObject({
	repository: z.string().min(1).optional(),
	mode: z.enum(['all', 'changed']).optional(),
});
const selectionSchema = z.strictObject({
	repository: z.string().min(1),
	id: z.string().min(1),
	target: z.string().min(1),
});
const updateBody = z.strictObject({selection: z.array(selectionSchema).min(1).max(500)});
const deferBody = z.strictObject({
	repository: z.string().min(1),
	package: z.string().min(1),
	project: z.string().optional(),
	to: z.string().optional(),
	reason: z.string(),
});
const removeDeferBody = z.strictObject({repository: z.string().min(1), index: z.number().int().nonnegative()});
const excludeBody = z
	.strictObject({
		repository: z.string().min(1),
		path: z.string().min(1).optional(),
		paths: z.array(z.string().min(1)).min(1).optional(),
	})
	.refine((value) => (value.path === undefined ? value.paths !== undefined : value.paths === undefined), {
		message: 'Provide either path or paths.',
	});
const removeExcludeBody = z.strictObject({repository: z.string().min(1), path: z.string().min(1)});
const replaceExcludeBody = z.strictObject({
	repository: z.string().min(1),
	previousPath: z.string().min(1),
	path: z.string().min(1),
});

class HttpError extends Error {
	readonly status: number;

	constructor(message: string, status: number) {
		super(message);
		this.status = status;
	}
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
	const body = JSON.stringify(payload);
	response.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'content-length': Buffer.byteLength(body),
		'cache-control': 'no-store',
		'x-content-type-options': 'nosniff',
	});
	response.end(body);
}

function sendHtml(response: ServerResponse, html: string): void {
	response.writeHead(200, {
		'content-type': 'text/html; charset=utf-8',
		'content-length': Buffer.byteLength(html),
		'cache-control': 'no-store',
		'x-content-type-options': 'nosniff',
		'referrer-policy': 'no-referrer',
		'x-frame-options': 'DENY',
		'content-security-policy':
			"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	});
	response.end(html);
}

function sameToken(provided: string | undefined, expected: string): boolean {
	if (provided === undefined) {
		return false;
	}
	const left = Buffer.from(provided);
	const right = Buffer.from(expected);
	return left.length === right.length && timingSafeEqual(left, right);
}

function parseSchema<T>(schema: z.ZodType<T>, value: unknown): T {
	const result = schema.safeParse(value);
	if (!result.success) {
		throw new HttpError(z.prettifyError(result.error), 400);
	}
	return result.data;
}

async function readJson(request: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
		size += buffer.length;
		if (size > BODY_LIMIT) {
			throw new HttpError('Request body is too large.', 413);
		}
		chunks.push(buffer);
	}
	const text = Buffer.concat(chunks).toString('utf8');
	if (text.trim() === '') {
		return {};
	}
	try {
		return JSON.parse(text) as unknown;
	} catch {
		throw new HttpError('Request body is not valid JSON.', 400);
	}
}

function requestToken(request: IncomingMessage): string | undefined {
	const header = request.headers['x-dashboard-token'];
	return typeof header === 'string' ? header : undefined;
}

/** Starts the loopback-only interactive dashboard server. */
export async function startDashboardServer(options: DashboardServerOptions): Promise<DashboardServer> {
	const service = await createDashboardService(options);
	const sessionToken = randomBytes(32).toString('hex');
	const html = renderWebDashboard(sessionToken);
	const clients = new Set<ServerResponse>();
	let listeningPort = 0;

	function broadcast(): void {
		if (clients.size === 0) {
			return;
		}
		const event = `event: snapshot\ndata: ${JSON.stringify(service.snapshot())}\n\n`;
		for (const client of clients) {
			if (!client.destroyed && !client.writableEnded) {
				client.write(event);
			}
		}
	}

	const unsubscribe = service.subscribe(broadcast);
	const heartbeat = setInterval(() => {
		for (const client of clients) {
			if (!client.destroyed && !client.writableEnded) {
				client.write(': keep-alive\n\n');
			}
		}
	}, 15_000);
	heartbeat.unref();

	function authenticate(request: IncomingMessage): void {
		if (!sameToken(requestToken(request), sessionToken)) {
			throw new HttpError('Unauthorized dashboard request.', 401);
		}
	}

	function assertMutation(request: IncomingMessage): void {
		const expectedHost = `127.0.0.1:${listeningPort}`;
		const origin = request.headers.origin;
		if (origin !== `http://${expectedHost}`) {
			throw new HttpError('Cross-origin dashboard request rejected.', 403);
		}
		const contentType = request.headers['content-type'];
		if (typeof contentType !== 'string' || !contentType.toLowerCase().startsWith('application/json')) {
			throw new HttpError('Expected an application/json request body.', 415);
		}
	}

	function openEvents(request: IncomingMessage, response: ServerResponse, url: URL): void {
		const token = requestToken(request) ?? url.searchParams.get('token') ?? undefined;
		if (!sameToken(token, sessionToken)) {
			throw new HttpError('Unauthorized dashboard request.', 401);
		}
		response.writeHead(200, {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-cache, no-transform',
			connection: 'keep-alive',
			'x-accel-buffering': 'no',
			'x-content-type-options': 'nosniff',
		});
		response.write(`event: snapshot\ndata: ${JSON.stringify(service.snapshot())}\n\n`);
		clients.add(response);
		const cleanup = (): void => {
			clients.delete(response);
		};
		response.on('close', cleanup);
		request.on('aborted', cleanup);
	}

	async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const method = request.method ?? 'GET';
		const expectedHost = `127.0.0.1:${listeningPort}`;
		if (request.headers.host !== expectedHost) {
			throw new HttpError('Invalid Host header.', 403);
		}
		const url = new URL(request.url ?? '/', `http://${expectedHost}`);
		const path = url.pathname;
		if (method === 'GET' && path === '/') {
			sendHtml(response, html);
			return;
		}
		if (method === 'GET' && path === '/favicon.ico') {
			response.writeHead(204).end();
			return;
		}
		if (!path.startsWith('/api/')) {
			throw new HttpError('Not found.', 404);
		}
		if (method === 'GET' && path === '/api/events') {
			openEvents(request, response, url);
			return;
		}
		authenticate(request);
		if (method === 'GET' && path === '/api/state') {
			sendJson(response, 200, service.snapshot());
			return;
		}
		if (method === 'POST' || method === 'DELETE' || method === 'PUT') {
			assertMutation(request);
		}
		if (method === 'POST' && path === '/api/refresh') {
			const body = parseSchema(refreshBody, await readJson(request));
			const job = service.refresh(body.repository, body.mode);
			sendJson(response, 202, {job});
			return;
		}
		if (method === 'POST' && path === '/api/update') {
			const body = parseSchema(updateBody, await readJson(request));
			const job = service.update(body.selection);
			sendJson(response, 202, {job});
			return;
		}
		if (method === 'POST' && path === '/api/defer') {
			const body = parseSchema(deferBody, await readJson(request));
			const input: DeferInput = {
				repository: body.repository,
				package: body.package,
				reason: body.reason,
				...(body.project === undefined ? {} : {project: body.project}),
				...(body.to === undefined ? {} : {to: body.to}),
			};
			const job = await service.addDefer(input);
			sendJson(response, 202, {job});
			return;
		}
		if (method === 'DELETE' && path === '/api/defer') {
			const body = parseSchema(removeDeferBody, await readJson(request));
			const job = await service.removeDefer(body.repository, body.index);
			sendJson(response, 202, {job});
			return;
		}
		if (method === 'POST' && path === '/api/exclude/preview') {
			const body = parseSchema(excludeBody, await readJson(request));
			const preview = await service.previewExclusions(body.repository, body.path === undefined ? (body.paths ?? []) : [body.path]);
			sendJson(response, 200, preview);
			return;
		}
		if (method === 'POST' && path === '/api/exclude') {
			const body = parseSchema(excludeBody, await readJson(request));
			const job = await service.exclude(body.repository, body.path === undefined ? (body.paths ?? []) : body.path);
			sendJson(response, 202, {job});
			return;
		}
		if (method === 'PUT' && path === '/api/exclude') {
			const body = parseSchema(replaceExcludeBody, await readJson(request));
			const job = await service.replaceExclude(body.repository, body.previousPath, body.path);
			sendJson(response, 202, {job});
			return;
		}
		if (method === 'DELETE' && path === '/api/exclude') {
			const body = parseSchema(removeExcludeBody, await readJson(request));
			const job = await service.removeExclude(body.repository, body.path);
			sendJson(response, 202, {job});
			return;
		}
		const repositoryChanges = /^\/api\/repositories\/([^/]+)\/changes$/u.exec(path);
		if (method === 'GET' && repositoryChanges?.[1] !== undefined) {
			let name: string;
			try {
				name = decodeURIComponent(repositoryChanges[1]);
			} catch {
				throw new HttpError('Invalid repository name encoding.', 400);
			}
			const changes = await service.changes(name);
			sendJson(response, 200, changes);
			return;
		}
		const jobAction = /^\/api\/jobs\/([^/]+)\/(cancel|retry)$/u.exec(path);
		if (method === 'POST' && jobAction?.[1] !== undefined && jobAction[2] !== undefined) {
			let id: string;
			try {
				id = decodeURIComponent(jobAction[1]);
			} catch {
				throw new HttpError('Invalid operation ID encoding.', 400);
			}
			await readJson(request);
			const job: DashboardJob = jobAction[2] === 'cancel' ? service.cancelJob(id) : service.retryJob(id);
			sendJson(response, 202, {job});
			return;
		}
		throw new HttpError('Not found.', 404);
	}

	async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
		try {
			await route(request, response);
		} catch (error) {
			if (response.headersSent) {
				response.end();
				return;
			}
			if (error instanceof HttpError || error instanceof DashboardError) {
				sendJson(response, error.status, {error: error.message});
			} else {
				sendJson(response, 500, {error: errorMessage(error)});
			}
		}
	}

	const server = createServer((request, response) => {
		void handle(request, response);
	});
	try {
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(options.port ?? 0, '127.0.0.1', () => {
				server.off('error', reject);
				resolve();
			});
		});
	} catch (error) {
		clearInterval(heartbeat);
		unsubscribe();
		await service.stop();
		throw error;
	}
	const address = server.address();
	if (address === null || typeof address === 'string') {
		clearInterval(heartbeat);
		unsubscribe();
		await service.stop();
		throw new Error('Dashboard server did not bind to a TCP port.');
	}
	listeningPort = address.port;
	const url = `http://127.0.0.1:${listeningPort}`;
	let closing: Promise<void> | undefined;

	const onAbort = (): void => {
		void close();
	};

	const close = (): Promise<void> => {
		if (closing !== undefined) {
			return closing;
		}
		closing = (async () => {
			options.signal?.removeEventListener('abort', onAbort);
			clearInterval(heartbeat);
			unsubscribe();
			for (const client of clients) {
				if (!client.destroyed && !client.writableEnded) {
					client.end();
				}
			}
			clients.clear();
			await service.stop();
			const closed = new Promise<void>((resolve, reject) => {
				server.close((error) => {
					if (error) {
						reject(error);
					} else {
						resolve();
					}
				});
			});
			server.closeAllConnections?.();
			await closed;
		})();
		return closing;
	};

	options.signal?.addEventListener('abort', onAbort, {once: true});
	if (options.signal?.aborted) {
		onAbort();
	}

	return {
		url,
		port: listeningPort,
		service,
		whenIdle: () => service.whenIdle(),
		close,
	};
}
