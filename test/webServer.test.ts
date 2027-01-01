import {strict as assert} from 'node:assert';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {request as httpRequest} from 'node:http';
import {basename, join} from 'node:path';
import {runInNewContext, Script} from 'node:vm';

import {test, type TestContext} from 'vitest';
import {z} from 'zod';

import {type DashboardState} from '../src/dashboardService.js';
import {type FleetRepository, type FleetRun} from '../src/fleet.js';
import {readFleetConfig, scanConfigFor} from '../src/fleetConfig.js';
import {type GitReadiness} from '../src/gitReadiness.js';
import {problem} from '../src/project.js';
import {type Repository} from '../src/github.js';
import {renderWebDashboard} from '../src/webDashboard.js';
import {type RepositoryChanges} from '../src/repositoryChanges.js';
import {type RepositoryRefreshProbe, type RepositoryRefreshProbeOptions, repositoryRefreshState} from '../src/repositoryRefresh.js';
import {type RepositoryUpdateOptions, type RepositoryUpdateResult} from '../src/repositoryUpdate.js';
import {isUpdate, type Finding, type Update} from '../src/scan.js';
import {startDashboardServer, type DashboardServer} from '../src/webServer.js';
import {resolveWorkingCopy} from '../src/workingCopy.js';
import {temporary} from './temporary.js';

function repository(name: string, overrides: Partial<Repository> = {}): Repository {
	return {
		name,
		fullName: `owner/${name}`,
		private: false,
		archived: false,
		disabled: false,
		fork: false,
		defaultBranch: 'main',
		pushedAt: null,
		url: `https://github.example/owner/${name}`,
		cloneUrl: `https://github.example/owner/${name}.git`,
		...overrides,
	};
}

function update(pkg: string): Update {
	return {
		id: `.:dependencies:${pkg}`,
		project: '.',
		section: 'dependencies',
		package: pkg,
		declared: '^1.0.0',
		status: 'update',
		reason: 'Update the declaration and lockfile.',
		current: '1.0.0',
		latest: '2.0.0',
		target: '1.1.0',
		replacement: '^1.1.0',
	};
}

function report(name: string, findings: readonly Update[] = [], overrides: Partial<FleetRepository> = {}): FleetRepository {
	const status = findings.length > 0 ? 'updates' : 'clean';
	return {
		name,
		url: `https://github.example/owner/${name}`,
		localPath: null,
		private: false,
		archived: false,
		fork: false,
		defaultBranch: 'main',
		pushedAt: null,
		commit: null,
		latestRelease: null,
		checks: 'none',
		deployment: null,
		status,
		reason: null,
		totals: {
			projects: 1,
			outdated: findings.length,
			eligible: findings.length,
			review: 0,
			blocked: 0,
			deferred: 0,
			linked: 0,
			unsupported: 0,
			problems: 0,
		},
		projects: [{path: '.', manager: 'npm', workspace: '.', lockfile: 'package-lock.json', verify: ['npm', 'test'], status: 'supported'}],
		findings,
		problems: [],
		warnings: [],
		...overrides,
	};
}

function deferred<T>(): {readonly promise: Promise<T>; readonly resolve: (value: T) => void; readonly reject: (reason: unknown) => void} {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((ready, fail) => {
		resolve = ready;
		reject = fail;
	});
	return {promise, resolve, reject};
}

type Fixture = {
	readonly server: DashboardServer;
	readonly base: string;
	readonly token: string;
	readonly root: string;
	reports: Map<string, FleetRepository>;
	readonly scanCalls: {readonly name: string; readonly config: string[]; readonly exclude: string[]}[];
	readonly updateCalls: RepositoryUpdateOptions[];
	readonly scanOverrides: Map<string, (repository: Repository, options: FleetRun) => Promise<FleetRepository> | FleetRepository>;
	readonly updateOverrides: Map<string, (options: RepositoryUpdateOptions) => Promise<RepositoryUpdateResult> | RepositoryUpdateResult>;
	readonly changesOverrides: Map<
		string,
		(localPath: string, repository: FleetRepository) => Promise<RepositoryChanges> | RepositoryChanges
	>;
	readonly refreshOverrides: Map<
		string,
		(options: RepositoryRefreshProbeOptions) => Promise<RepositoryRefreshProbe> | RepositoryRefreshProbe
	>;
	readonly readinessOverrides: Map<string, GitReadiness>;
};

async function http(
	base: string,
	path: string,
	options: {
		readonly method?: string;
		readonly token?: string;
		readonly body?: unknown;
		readonly rawBody?: string;
		readonly origin?: string | null;
		readonly contentType?: string | null;
	} = {},
): Promise<{readonly status: number; readonly data: unknown; readonly text: string; readonly headers: Headers}> {
	const method = options.method ?? 'GET';
	const headers: Record<string, string> = {};
	if (options.token !== undefined) {
		headers['x-dashboard-token'] = options.token;
	}
	let body: string | undefined;
	if (method === 'POST' || method === 'DELETE' || method === 'PUT') {
		if (options.origin !== null) {
			headers['origin'] = options.origin === undefined ? base : options.origin;
		}
		if (options.contentType !== null) {
			headers['content-type'] = options.contentType ?? 'application/json';
		}
		body = options.rawBody ?? JSON.stringify(options.body ?? {});
	}
	const response = await fetch(`${base}${path}`, {method, headers, ...(body === undefined ? {} : {body})});
	const text = await response.text();
	let data: unknown = null;
	try {
		data = text ? JSON.parse(text) : null;
	} catch {
		data = null;
	}
	return {status: response.status, data, text, headers: response.headers};
}

async function fixture(
	context: TestContext,
	options: {
		readonly extraDefer?: readonly {readonly package: string; readonly to: string; readonly reason: string}[];
		readonly allSkipped?: boolean;
		readonly concurrency?: number;
	} = {},
): Promise<Fixture> {
	const root = await temporary(context);
	const repositories = options.allSkipped
		? [repository('skip')]
		: [repository('alpha'), repository('beta'), repository('gamma'), repository('skip'), repository('missing'), repository('problem')];
	await mkdir(join(root, 'alpha'));
	await mkdir(join(root, 'beta'));
	await mkdir(join(root, 'problem'));
	await writeFile(
		join(root, 'dependency-maintainer.fleet.json'),
		JSON.stringify({
			concurrency: options.concurrency ?? 1,
			discoveryRoots: [],
			localPaths: {alpha: 'alpha', beta: 'beta', missing: 'missing', problem: 'problem'},
			repositories: {exclude: ['skip']},
			scan: {verify: ['npm', 'test']},
		}),
	);
	const config = await readFleetConfig(root, undefined);
	const reports = new Map<string, FleetRepository>([
		['alpha', report('alpha', [update('pkg-a')])],
		['beta', report('beta', [update('pkg-b')])],
		['gamma', report('gamma', [update('pkg-g')])],
		[
			'problem',
			report('problem', [update('pkg-problem')], {
				status: 'error',
				reason: 'Broken lockfile.',
				totals: {projects: 1, outdated: 1, eligible: 0, review: 0, blocked: 0, deferred: 0, linked: 0, unsupported: 0, problems: 1},
				problems: [problem({project: '.', code: 'scan-lockfile', message: 'Broken lockfile.'})],
			}),
		],
		[
			'missing',
			report('missing', [], {
				status: 'error',
				reason: `Configured local checkout does not exist: ${join(root, 'missing')}`,
				totals: {projects: 0, outdated: 0, eligible: 0, review: 0, blocked: 0, deferred: 0, linked: 0, unsupported: 0, problems: 1},
				projects: [],
				problems: [problem({project: '.', code: 'discovery-error', message: 'Missing local checkout.'})],
			}),
		],
	]);
	const scanCalls: {readonly name: string; readonly config: string[]; readonly exclude: string[]}[] = [];
	const updateCalls: RepositoryUpdateOptions[] = [];
	const scanOverrides: Fixture['scanOverrides'] = new Map();
	const updateOverrides: Fixture['updateOverrides'] = new Map();
	const changesOverrides: Fixture['changesOverrides'] = new Map();
	const refreshOverrides: Fixture['refreshOverrides'] = new Map();
	const readinessOverrides: Fixture['readinessOverrides'] = new Map();
	const server = await startDashboardServer({
		root,
		config,
		configPath: join(root, 'dependency-maintainer.fleet.json'),
		token: 'github-token',
		apiUrl: 'https://api.github.example',
		...(options.extraDefer === undefined ? {} : {extraDefer: options.extraDefer}),
		dependencies: {
			listRepositories: () => Promise.resolve({owner: 'owner', repositories}),
			scanRepository: (repo, scanOptions) => {
				const effective = scanConfigFor(scanOptions.config, repo.name);
				scanCalls.push({
					name: repo.name,
					config: effective.defer.map((rule) => `${rule.package}@${rule.to}`),
					exclude: [...effective.exclude],
				});
				const override = scanOverrides.get(repo.name);
				if (override) {
					return Promise.resolve(override(repo, scanOptions));
				}
				const entry = reports.get(repo.name);
				if (entry === undefined) {
					throw new Error(`No fake report for ${repo.name}`);
				}
				return Promise.resolve(entry);
			},
			ensureWorkingCopy: async (copyOptions) => {
				const workingCopy = await resolveWorkingCopy(copyOptions.root, copyOptions.config, copyOptions.repository, copyOptions.signal);
				if (workingCopy.ready) {
					return workingCopy;
				}
				if (workingCopy.kind === 'managed') {
					await mkdir(workingCopy.path, {recursive: true});
					return {...workingCopy, ready: true};
				}
				throw new Error(`Local working copy is unavailable: ${workingCopy.path}.`);
			},
			updateRepository: async (updateOptions) => {
				updateCalls.push(updateOptions);
				if (updateOptions.selections.length === 0) {
					throw new Error('No selections');
				}
				const name = basename(updateOptions.root);
				const override = updateOverrides.get(name);
				if (override) {
					return override(updateOptions);
				}
				const current = reports.get(name);
				const selected: Update[] = updateOptions.selections.map((selection) => {
					const finding = current?.findings.find((item) => item.id === selection.id);
					if (!finding || !isUpdate(finding)) {
						throw new Error(`Stale fake selection ${selection.id}`);
					}
					return finding;
				});
				const ids = new Set(updateOptions.selections.map((selection) => selection.id));
				if (current) {
					const findings = current.findings.filter((finding) => !ids.has(finding.id));
					reports.set(
						name,
						report(
							name,
							findings.filter((finding): finding is Update => finding.status === 'update'),
							{
								status: findings.length > 0 ? 'updates' : 'clean',
								totals: {...current.totals, outdated: findings.length, eligible: findings.length},
							},
						),
					);
				}
				return {changed: ['package-lock.json'], updates: selected};
			},
			changes: async (localPath, current) => {
				const override = changesOverrides.get(current.name);
				if (override) {
					return override(localPath, current);
				}
				return {
					repository: current.name,
					files: ['package-lock.json'],
					diff: 'diff --git a/package-lock.json b/package-lock.json\n+updated',
				};
			},
			refreshState: async (probeOptions) => {
				const override = refreshOverrides.get(probeOptions.repository.name);
				if (override) {
					return override(probeOptions);
				}
				if (!probeOptions.workingCopy.ready && probeOptions.workingCopy.kind === 'managed') {
					return {
						fingerprint: `managed:${probeOptions.repository.name}`,
						remoteChanged: false,
						reason: null,
					};
				}
				return repositoryRefreshState(probeOptions);
			},
			readiness: (path) => {
				const override = readinessOverrides.get(basename(path));
				if (override) {
					return Promise.resolve(override);
				}
				return Promise.resolve({
					ready: true,
					state: 'ready',
					branch: 'main',
					upstream: 'origin/main',
					ahead: 0,
					behind: 0,
					staged: 0,
					modified: 0,
					untracked: 0,
					summary: '',
					reason: '',
					suggestion: '',
				});
			},
		},
	});
	context.onTestFinished(async () => {
		await server.close();
	});
	const page = await fetch(server.url);
	assert.equal(page.status, 200);
	const html = await page.text();
	const token = /<meta name="dashboard-token" content="([^"]+)">/u.exec(html)?.[1];
	assert(token);
	return {
		server,
		base: server.url,
		token,
		root,
		reports,
		scanCalls,
		updateCalls,
		scanOverrides,
		updateOverrides,
		changesOverrides,
		refreshOverrides,
		readinessOverrides,
	};
}

function jobFrom(response: {readonly data: unknown}): {readonly id: string; readonly status: string; readonly label: string} {
	const data = response.data as {readonly job: {readonly id: string; readonly status: string; readonly label: string}};
	return data.job;
}

async function state(base: string, token: string): Promise<DashboardState> {
	const response = await http(base, '/api/state', {token});
	assert.equal(response.status, 200);
	return response.data as DashboardState;
}

test('live server serves the shell, protects API requests, and reports incremental scan state', async (context) => {
	const fixtureValue = await fixture(context, {extraDefer: [{package: 'typescript', to: '>=7', reason: 'Wait.'}]});
	await fixtureValue.server.whenIdle();
	const htmlResponse = await fetch(`${fixtureValue.base}/`);
	assert.equal(htmlResponse.status, 200);
	const html = await htmlResponse.text();
	assert.match(html, /<title>Dependency maintainer<\/title>/);
	assert.match(html, /id="refresh-changed"/);
	assert.match(html, /id="refresh-toggle"/);
	assert.match(html, /id="refresh-menu"[^>]*role="menu"/);
	assert.match(html, /id="refresh-all"/);
	assert.match(html, /id="update-all"/);
	assert.match(html, /id="repo-status"/);
	assert.match(html, /id="repo-git-status"/);
	assert.doesNotMatch(html, /id="repo-sort"/);
	assert.doesNotMatch(html, />Sort</);
	assert.match(html, /id="operation-progress"/);
	assert.match(html, /id="show-inactive"/);
	assert.match(html, /id="hidden-repository-count"/);
	assert.match(html, /class="repo-select"/);
	assert.doesNotMatch(html, /class="project-select"/);
	assert.match(htmlResponse.headers.get('content-security-policy') ?? '', /default-src 'none'/);
	assert.equal((await fetch(`${fixtureValue.base}/favicon.ico`)).status, 204);
	assert.equal((await fetch(`${fixtureValue.base}/not-found`)).status, 404);

	const invalidHost = await new Promise<number>((resolve, reject) => {
		const target = new URL(fixtureValue.base);
		const request = httpRequest(
			{hostname: target.hostname, port: target.port, path: '/', method: 'GET', headers: {host: `evil.example:${target.port}`}},
			(response) => {
				response.resume();
				response.on('end', () => resolve(response.statusCode ?? 0));
			},
		);
		request.on('error', reject);
		request.end();
	});
	assert.equal(invalidHost, 403);
	const unauthorized = await http(fixtureValue.base, '/api/state');
	assert.equal(unauthorized.status, 401);
	const wrongToken = await http(fixtureValue.base, '/api/state', {token: 'wrong'});
	assert.equal(wrongToken.status, 401);
	const current = await state(fixtureValue.base, fixtureValue.token);
	assert.equal(current.owner, 'owner');
	assert.equal(current.root, fixtureValue.root);
	assert.deepEqual(
		current.repositories.map(({name, writable, report: repositoryReport}) => ({
			name,
			writable,
			status: repositoryReport?.status ?? null,
		})),
		[
			{name: 'alpha', writable: true, status: 'updates'},
			{name: 'beta', writable: true, status: 'updates'},
			{name: 'gamma', writable: true, status: 'updates'},
			{name: 'skip', writable: false, status: 'skipped'},
			{name: 'missing', writable: false, status: 'error'},
			{name: 'problem', writable: true, status: 'error'},
		],
	);
	const gamma = current.repositories.find(({name}) => name === 'gamma');
	assert.equal(gamma?.localKind, 'managed');
	assert.equal(gamma?.localReady, false);
	assert.match(gamma?.localPath ?? '', /\.dependency-maintainer[/\\]workspaces[/\\]owner[/\\]gamma$/u);
	assert.equal(current.jobs.length, 1);
	assert.equal(current.jobs[0]?.label, 'Initial refresh');
	assert.equal(current.jobs[0]?.status, 'succeeded');
	assert.ok(fixtureValue.scanCalls.every((call) => call.config.includes('typescript@>=7')));
	assert.ok(!fixtureValue.scanCalls.some((call) => call.name === 'skip'));

	const crossOrigin = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		origin: 'https://evil.example',
		body: {},
	});
	assert.equal(crossOrigin.status, 403);
	const missingContentType = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		body: {},
		contentType: null,
	});
	assert.equal(missingContentType.status, 415);
	const wrongHost = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		origin: 'http://localhost',
		body: {},
	});
	assert.equal(wrongHost.status, 403);
	const invalidJson = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		rawBody: '{bad',
	});
	assert.equal(invalidJson.status, 400);
	assert.match(String((invalidJson.data as {error: string}).error), /not valid JSON/);
	const invalidSchema = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		body: {unexpected: true},
	});
	assert.equal(invalidSchema.status, 400);

	const controller = new AbortController();
	const events = await fetch(`${fixtureValue.base}/api/events?token=${fixtureValue.token}`, {signal: controller.signal});
	assert.equal(events.status, 200);
	assert.match(events.headers.get('content-type') ?? '', /text\/event-stream/);
	const reader = events.body?.getReader();
	assert(reader);
	const decoder = new TextDecoder();
	let buffer = '';
	const readUntil = async (pattern: RegExp): Promise<void> => {
		for (let attempts = 0; attempts < 20 && !pattern.test(buffer); attempts++) {
			const chunk = await reader.read();
			if (chunk.done) {
				break;
			}
			buffer += decoder.decode(z.instanceof(Uint8Array).parse(chunk.value), {stream: true});
		}
		assert.match(buffer, pattern);
	};
	await readUntil(/event: snapshot/);
	buffer = '';
	const queued = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		body: {repository: 'alpha'},
	});
	assert.equal(queued.status, 202);
	await readUntil(/Refresh alpha/);
	controller.abort();
	await reader.cancel().catch(() => undefined);
	const restrictedEvents = await fetch(`${fixtureValue.base}/api/events?token=wrong`);
	assert.equal(restrictedEvents.status, 401);
	await fixtureValue.server.whenIdle();
});

test('refresh queues all repositories, supports cancellation, and retries failed and cancelled operations', async (context) => {
	const fixtureValue = await fixture(context);
	await fixtureValue.server.whenIdle();
	const before = (await state(fixtureValue.base, fixtureValue.token)).jobs.length;

	const unknown = await http(fixtureValue.base, '/api/refresh', {method: 'POST', token: fixtureValue.token, body: {repository: 'unknown'}});
	assert.equal(unknown.status, 404);
	const skipped = await http(fixtureValue.base, '/api/refresh', {method: 'POST', token: fixtureValue.token, body: {repository: 'skip'}});
	assert.equal(skipped.status, 409);
	const all = await http(fixtureValue.base, '/api/refresh', {method: 'POST', token: fixtureValue.token, body: {}});
	assert.equal(all.status, 202);
	const allJob = jobFrom(all);
	assert.equal(allJob.label, 'Refresh all repositories');
	await fixtureValue.server.whenIdle();
	assert.equal(fixtureValue.scanCalls.filter((call) => call.name === 'alpha').length, 2);

	const gate = deferred<void>();
	let started!: () => void;
	const startedPromise = new Promise<void>((ready) => {
		started = ready;
	});
	fixtureValue.scanOverrides.set('beta', async (repo, scanOptions) => {
		started();
		return new Promise<FleetRepository>((resolve, reject) => {
			const abort = (): void => {
				reject(new Error('Interrupted.'));
			};
			scanOptions.signal.addEventListener('abort', abort, {once: true});
			if (scanOptions.signal.aborted) {
				abort();
			}
			void gate.promise.then(() => {
				scanOptions.signal.removeEventListener('abort', abort);
				const entry = fixtureValue.reports.get(repo.name);
				if (entry) {
					resolve(entry);
				}
			});
		});
	});
	const running = await http(fixtureValue.base, '/api/refresh', {method: 'POST', token: fixtureValue.token, body: {repository: 'beta'}});
	assert.equal(running.status, 202);
	const runningJob = jobFrom(running);
	await startedPromise;
	const queued = await http(fixtureValue.base, '/api/refresh', {method: 'POST', token: fixtureValue.token, body: {repository: 'alpha'}});
	assert.equal(queued.status, 202);
	const queuedJob = jobFrom(queued);
	assert.equal(queuedJob.status, 'queued');

	const cancelledQueued = await http(fixtureValue.base, `/api/jobs/${queuedJob.id}/cancel`, {
		method: 'POST',
		token: fixtureValue.token,
		body: {},
	});
	assert.equal(cancelledQueued.status, 202);
	assert.equal(jobFrom(cancelledQueued).status, 'cancelled');
	const cancelledRunning = await http(fixtureValue.base, `/api/jobs/${runningJob.id}/cancel`, {
		method: 'POST',
		token: fixtureValue.token,
		body: {},
	});
	assert.equal(cancelledRunning.status, 202);
	await fixtureValue.server.whenIdle();
	const afterCancel = await state(fixtureValue.base, fixtureValue.token);
	assert.equal(afterCancel.jobs.find((job) => job.id === runningJob.id)?.status, 'cancelled');
	const alreadyCancelled = await http(fixtureValue.base, `/api/jobs/${runningJob.id}/cancel`, {
		method: 'POST',
		token: fixtureValue.token,
		body: {},
	});
	assert.equal(alreadyCancelled.status, 409);

	const retryCancelled = await http(fixtureValue.base, `/api/jobs/${queuedJob.id}/retry`, {
		method: 'POST',
		token: fixtureValue.token,
		body: {},
	});
	assert.equal(retryCancelled.status, 202);
	assert.equal(jobFrom(retryCancelled).label, 'Retry: Refresh alpha');
	await fixtureValue.server.whenIdle();

	fixtureValue.scanOverrides.set('missing', () => {
		throw new Error('Simulated refresh failure.');
	});
	const failing = await http(fixtureValue.base, '/api/refresh', {method: 'POST', token: fixtureValue.token, body: {repository: 'missing'}});
	const failingJob = jobFrom(failing);
	await fixtureValue.server.whenIdle();
	const failedState = await state(fixtureValue.base, fixtureValue.token);
	const failed = failedState.jobs.find((job) => job.id === failingJob.id);
	assert.equal(failed?.status, 'failed');
	assert.match(failed?.logs.join('\n') ?? '', /Simulated refresh failure/);
	fixtureValue.scanOverrides.delete('missing');
	const retried = await http(fixtureValue.base, `/api/jobs/${failingJob.id}/retry`, {method: 'POST', token: fixtureValue.token, body: {}});
	assert.equal(retried.status, 202);
	await fixtureValue.server.whenIdle();
	const retriedState = await state(fixtureValue.base, fixtureValue.token);
	const retriedJob = retriedState.jobs.find((job) => job.id === (retried.data as {job: {id: string}}).job.id);
	assert.equal(retriedJob?.status, 'succeeded');
	const retrySucceeded = await http(fixtureValue.base, `/api/jobs/${retriedJob?.id}/retry`, {
		method: 'POST',
		token: fixtureValue.token,
		body: {},
	});
	assert.equal(retrySucceeded.status, 409);
	const unknownJob = await http(fixtureValue.base, '/api/jobs/missing/retry', {method: 'POST', token: fixtureValue.token, body: {}});
	assert.equal(unknownJob.status, 404);
	const unknownCancel = await http(fixtureValue.base, '/api/jobs/missing/cancel', {method: 'POST', token: fixtureValue.token, body: {}});
	assert.equal(unknownCancel.status, 404);
	assert.ok((await state(fixtureValue.base, fixtureValue.token)).jobs.length > before);
});

test('changed refresh skips repositories whose scan inputs and remote branch are unchanged', async (context) => {
	const fixtureValue = await fixture(context);
	await fixtureValue.server.whenIdle();
	const initialScans = fixtureValue.scanCalls.length;
	await writeFile(join(fixtureValue.root, 'alpha', 'package.json'), JSON.stringify({dependencies: {example: '^1.0.0'}}));
	const changed = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		body: {mode: 'changed'},
	});
	assert.equal(changed.status, 202);
	const changedJob = jobFrom(changed);
	assert.equal(changedJob.label, 'Refresh changed repositories');
	await fixtureValue.server.whenIdle();
	const first = (await state(fixtureValue.base, fixtureValue.token)).jobs.find((job) => job.id === changedJob.id);
	assert.deepEqual(first?.refresh, {mode: 'changed', checked: 5, refreshed: 3, unchanged: 2, failed: 0});
	assert.match(first?.message ?? '', /5 repositories checked · 3 refreshed · 2 unchanged · 0 failed/);
	assert.equal(first?.logs.filter((line) => line === 'beta: unchanged' || line === 'gamma: unchanged').length, 2);
	assert.equal(fixtureValue.scanCalls.length - initialScans, 3);
	assert.equal(fixtureValue.scanCalls.filter((call) => call.name === 'alpha').length, 2);
	assert.equal(fixtureValue.scanCalls.filter((call) => call.name === 'beta').length, 1);
	assert.equal(fixtureValue.scanCalls.filter((call) => call.name === 'gamma').length, 1);

	const unchanged = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		body: {mode: 'changed'},
	});
	assert.equal(unchanged.status, 202);
	await fixtureValue.server.whenIdle();
	const second = (await state(fixtureValue.base, fixtureValue.token)).jobs.find((job) => job.id === jobFrom(unchanged).id);
	assert.deepEqual(second?.refresh, {mode: 'changed', checked: 5, refreshed: 2, unchanged: 3, failed: 0});
	assert.equal(fixtureValue.scanCalls.filter((call) => call.name === 'alpha').length, 2);
	assert.equal(fixtureValue.scanCalls.filter((call) => call.name === 'beta').length, 1);

	fixtureValue.refreshOverrides.set('gamma', () => ({
		fingerprint: 'managed:gamma',
		remoteChanged: true,
		reason: 'remote branch changed',
	}));
	const remote = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		body: {mode: 'changed'},
	});
	assert.equal(remote.status, 202);
	await fixtureValue.server.whenIdle();
	const remoteJob = (await state(fixtureValue.base, fixtureValue.token)).jobs.find((job) => job.id === jobFrom(remote).id);
	assert.deepEqual(remoteJob?.refresh, {mode: 'changed', checked: 5, refreshed: 3, unchanged: 2, failed: 0});
	assert.equal(fixtureValue.scanCalls.filter((call) => call.name === 'gamma').length, 2);

	const all = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		body: {mode: 'all'},
	});
	assert.equal(all.status, 202);
	assert.equal(jobFrom(all).label, 'Refresh all repositories');
	await fixtureValue.server.whenIdle();
	assert.equal(fixtureValue.scanCalls.filter((call) => call.name === 'beta').length, 2);

	const invalidMode = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		body: {mode: 'unknown'},
	});
	assert.equal(invalidMode.status, 400);
});

test('refresh all reloads the repository inventory and removes deleted repositories', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'dependency-maintainer.fleet.json'), JSON.stringify({discoveryRoots: []}));
	const config = await readFleetConfig(root, undefined);
	let repositories = [repository('alpha'), repository('beta')];
	let failListing = false;
	let listCalls = 0;
	const scanCalls: string[] = [];
	const server = await startDashboardServer({
		root,
		config,
		configPath: join(root, 'dependency-maintainer.fleet.json'),
		token: 'github-token',
		apiUrl: 'https://api.github.example',
		dependencies: {
			listRepositories: () => {
				listCalls++;
				if (failListing) {
					return Promise.reject(new Error('GitHub listing failed.'));
				}
				return Promise.resolve({owner: 'owner', repositories});
			},
			scanRepository: (repo) => {
				scanCalls.push(repo.name);
				return Promise.resolve(report(repo.name));
			},
			ensureWorkingCopy: () => Promise.reject(new Error('Unused.')),
			updateRepository: () => Promise.reject(new Error('Unused.')),
			changes: () => Promise.reject(new Error('Unused.')),
		},
	});
	context.onTestFinished(async () => {
		await server.close();
	});
	await server.whenIdle();
	assert.equal(listCalls, 1);
	assert.deepEqual(
		server.service
			.snapshot()
			.repositories.map((entry) => entry.name)
			.sort(),
		['alpha', 'beta'],
	);

	repositories = [repository('alpha'), repository('gamma')];
	const reloaded = server.service.refresh();
	await server.whenIdle();
	const reloadedJob = server.service.snapshot().jobs.find((job) => job.id === reloaded.id);
	assert.equal(reloadedJob?.status, 'succeeded');
	assert.match(reloadedJob?.logs.join('\n') ?? '', /Repository list reloaded: 1 added, 1 removed/);
	assert.equal(listCalls, 2);
	const afterReload = server.service.snapshot();
	assert.deepEqual(afterReload.repositories.map((entry) => entry.name).sort(), ['alpha', 'gamma']);
	assert.ok(afterReload.repositories.every((entry) => entry.report !== null && entry.scannedAt !== null));
	assert.equal(scanCalls.filter((name) => name === 'alpha').length, 2);
	assert.equal(scanCalls.filter((name) => name === 'beta').length, 1);
	assert.equal(scanCalls.filter((name) => name === 'gamma').length, 1);

	failListing = true;
	const failed = server.service.refresh();
	await server.whenIdle();
	const failedJob = server.service.snapshot().jobs.find((job) => job.id === failed.id);
	assert.equal(failedJob?.status, 'failed');
	assert.match(failedJob?.logs.join('\n') ?? '', /GitHub listing failed/);
	assert.deepEqual(
		server.service
			.snapshot()
			.repositories.map((entry) => entry.name)
			.sort(),
		['alpha', 'gamma'],
	);

	failListing = false;
	repositories = [repository('alpha')];
	const retried = server.service.retryJob(failed.id);
	await server.whenIdle();
	const retriedJob = server.service.snapshot().jobs.find((job) => job.id === retried.id);
	assert.equal(retriedJob?.status, 'succeeded');
	assert.deepEqual(
		server.service.snapshot().repositories.map((entry) => entry.name),
		['alpha'],
	);
});

test('fleet refresh releases completed repositories and reports currently active repositories', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'dependency-maintainer.fleet.json'), JSON.stringify({concurrency: 2, discoveryRoots: []}));
	const config = await readFleetConfig(root, undefined);
	const gate = deferred<FleetRepository>();
	const betaStarted = deferred<void>();
	const server = await startDashboardServer({
		root,
		config,
		configPath: join(root, 'dependency-maintainer.fleet.json'),
		token: 'github-token',
		apiUrl: 'https://api.github.example',
		dependencies: {
			listRepositories: () => Promise.resolve({owner: 'owner', repositories: [repository('alpha'), repository('beta')]}),
			scanRepository: (repo) => {
				if (repo.name === 'alpha') {
					return Promise.resolve(report('alpha'));
				}
				betaStarted.resolve();
				return gate.promise;
			},
			ensureWorkingCopy: () => Promise.reject(new Error('Unused.')),
			updateRepository: () => Promise.reject(new Error('Unused.')),
			changes: () => Promise.reject(new Error('Unused.')),
		},
	});
	context.onTestFinished(async () => {
		await server.close();
	});
	await betaStarted.promise;
	let snapshot = server.service.snapshot();
	for (let attempt = 0; attempt < 50 && (snapshot.jobs[0]?.progress.completed ?? 0) < 1; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 10));
		snapshot = server.service.snapshot();
	}
	const alpha = snapshot.repositories.find(({name}) => name === 'alpha');
	const beta = snapshot.repositories.find(({name}) => name === 'beta');
	assert.equal(alpha?.report?.status, 'clean');
	assert.equal(alpha?.busy, false);
	assert.equal(beta?.busy, true);
	assert.deepEqual(snapshot.jobs[0]?.progress, {completed: 1, total: 2, current: 'beta', active: ['beta']});
	gate.resolve(report('beta'));
	await server.whenIdle();
	snapshot = server.service.snapshot();
	assert.ok(snapshot.repositories.every((repo) => !repo.busy));
	assert.equal(snapshot.jobs[0]?.status, 'succeeded');
	assert.equal(snapshot.jobs[0]?.progress.completed, 2);
});

test('fleet refresh lets a queued update run once its repository has finished', async (context) => {
	const fixtureValue = await fixture(context, {concurrency: 2});
	await fixtureValue.server.whenIdle();
	const gate = deferred<FleetRepository>();
	const betaStarted = deferred<void>();
	fixtureValue.scanOverrides.set('beta', () => {
		betaStarted.resolve();
		return gate.promise;
	});
	const refreshResponse = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		body: {mode: 'all'},
	});
	assert.equal(refreshResponse.status, 202);
	const refreshJob = jobFrom(refreshResponse);
	await betaStarted.promise;
	let current = await state(fixtureValue.base, fixtureValue.token);
	for (let attempt = 0; attempt < 50 && current.repositories.find(({name}) => name === 'alpha')?.busy !== false; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 10));
		current = await state(fixtureValue.base, fixtureValue.token);
	}
	assert.equal(current.repositories.find(({name}) => name === 'alpha')?.busy, false);
	assert.equal(current.jobs.find(({id}) => id === refreshJob.id)?.status, 'running');

	const updateResponse = await http(fixtureValue.base, '/api/update', {
		method: 'POST',
		token: fixtureValue.token,
		body: {selection: [{repository: 'alpha', id: '.:dependencies:pkg-a', target: '1.1.0'}]},
	});
	assert.equal(updateResponse.status, 202);
	const updateJob = jobFrom(updateResponse);
	try {
		let status = updateJob.status;
		for (let attempt = 0; attempt < 50 && status !== 'succeeded'; attempt++) {
			await new Promise((resolve) => setTimeout(resolve, 10));
			current = await state(fixtureValue.base, fixtureValue.token);
			status = current.jobs.find(({id}) => id === updateJob.id)?.status ?? status;
		}
		assert.equal(status, 'succeeded');
		assert.equal(current.jobs.find(({id}) => id === refreshJob.id)?.status, 'running');
	} finally {
		gate.resolve(report('beta'));
	}
	await fixtureValue.server.whenIdle();
});

test('update rejects repositories with an unsettled Git checkout and exposes the exact blocker', async (context) => {
	const fixtureValue = await fixture(context);
	await fixtureValue.server.whenIdle();
	fixtureValue.readinessOverrides.set('alpha', {
		ready: false,
		state: 'ahead',
		branch: 'main',
		upstream: 'origin/main',
		ahead: 1,
		behind: 0,
		staged: 0,
		modified: 0,
		untracked: 0,
		summary: '1 unpushed commit',
		reason: 'Branch main has 1 unpushed commit relative to origin/main.',
		suggestion: 'Push or reconcile it first.',
	});
	fixtureValue.server.service.refresh('alpha');
	await fixtureValue.server.whenIdle();
	const current = await state(fixtureValue.base, fixtureValue.token);
	const alpha = current.repositories.find(({name}) => name === 'alpha');
	assert.match(JSON.stringify(alpha?.git), /1 unpushed commit/);
	const response = await http(fixtureValue.base, '/api/update', {
		method: 'POST',
		token: fixtureValue.token,
		body: {selection: [{repository: 'alpha', id: '.:dependencies:pkg-a', target: '1.1.0'}]},
	});
	assert.equal(response.status, 409);
	assert.match(String((response.data as {error: string}).error), /cannot be updated: Branch main has 1 unpushed commit/);
	assert.match(String((response.data as {error: string}).error), /Push or reconcile it first\./);
});

test('update validates selections against current state and reports per-repository results', async (context) => {
	const fixtureValue = await fixture(context);
	await fixtureValue.server.whenIdle();
	const invalidBodies: {readonly body: unknown; readonly status: number; readonly pattern: RegExp}[] = [
		{body: {selection: []}, status: 400, pattern: /Too small/},
		{body: {selection: [{repository: 'unknown', id: 'x', target: '1.1.0'}]}, status: 400, pattern: /Unknown repository/},
		{
			body: {
				selection: [
					{repository: 'alpha', id: '.:dependencies:pkg-a', target: '1.1.0'},
					{repository: 'alpha', id: '.:dependencies:pkg-a', target: '1.1.0'},
				],
			},
			status: 400,
			pattern: /Duplicate selection/,
		},
		{body: {selection: [{repository: 'missing', id: '.:dependencies:x', target: '1.1.0'}]}, status: 409, pattern: /unavailable/},
		{
			body: {selection: [{repository: 'problem', id: '.:dependencies:pkg-problem', target: '1.1.0'}]},
			status: 409,
			pattern: /scan problems/,
		},
		{body: {selection: [{repository: 'skip', id: '.:dependencies:x', target: '1.1.0'}]}, status: 409, pattern: /skipped/},
		{
			body: {selection: [{repository: 'alpha', id: '.:dependencies:unknown', target: '1.1.0'}]},
			status: 409,
			pattern: /no longer available/,
		},
		{body: {selection: [{repository: 'alpha', id: '.:dependencies:pkg-a', target: '9.9.9'}]}, status: 409, pattern: /target changed/},
	];
	for (const invalid of invalidBodies) {
		const response = await http(fixtureValue.base, '/api/update', {method: 'POST', token: fixtureValue.token, body: invalid.body});
		assert.equal(response.status, invalid.status, `${JSON.stringify(invalid.body)} -> ${response.text}`);
		assert.match(String((response.data as {error: string}).error), invalid.pattern);
	}

	const selected = {repository: 'alpha', id: '.:dependencies:pkg-a', target: '1.1.0'};
	const updateResponse = await http(fixtureValue.base, '/api/update', {
		method: 'POST',
		token: fixtureValue.token,
		body: {selection: [selected]},
	});
	assert.equal(updateResponse.status, 202);
	const updateJob = jobFrom(updateResponse);
	assert.equal(updateJob.label, 'Update pkg-a in alpha');
	await fixtureValue.server.whenIdle();
	const updatedState = await state(fixtureValue.base, fixtureValue.token);
	const finished = updatedState.jobs.find((job) => job.id === updateJob.id);
	assert.equal(finished?.status, 'succeeded');
	assert.equal(finished?.result?.updated, 1);
	assert.deepEqual(finished?.result?.changedFiles, [{repository: 'alpha', path: 'package-lock.json'}]);
	assert.equal(updatedState.repositories.find(({name}) => name === 'alpha')?.report?.findings.length, 0);
	assert.equal(fixtureValue.updateCalls[0]?.config.verify?.[0], 'npm');
	assert.deepEqual(fixtureValue.updateCalls[0]?.selections, [{id: selected.id, target: selected.target}]);

	const managed = await http(fixtureValue.base, '/api/update', {
		method: 'POST',
		token: fixtureValue.token,
		body: {selection: [{repository: 'gamma', id: '.:dependencies:pkg-g', target: '1.1.0'}]},
	});
	assert.equal(managed.status, 202);
	await fixtureValue.server.whenIdle();
	const managedState = await state(fixtureValue.base, fixtureValue.token);
	assert.equal(managedState.jobs.find((job) => job.id === jobFrom(managed).id)?.status, 'succeeded');
	assert.match(fixtureValue.updateCalls[1]?.root ?? '', /\.dependency-maintainer[/\\]workspaces[/\\]owner[/\\]gamma$/u);

	fixtureValue.updateOverrides.set('beta', () => {
		throw new Error('Verification rejected the update.');
	});
	const failedResponse = await http(fixtureValue.base, '/api/update', {
		method: 'POST',
		token: fixtureValue.token,
		body: {selection: [{repository: 'beta', id: '.:dependencies:pkg-b', target: '1.1.0'}]},
	});
	const failedJob = jobFrom(failedResponse);
	await fixtureValue.server.whenIdle();
	const failedState = await state(fixtureValue.base, fixtureValue.token);
	const failed = failedState.jobs.find((job) => job.id === failedJob.id);
	assert.equal(failed?.status, 'failed');
	assert.match(failed?.result?.failures[0]?.message ?? '', /Verification rejected/);
	assert.equal(failedState.repositories.find(({name}) => name === 'beta')?.report?.findings.length, 1);

	fixtureValue.updateOverrides.delete('beta');
	const retry = await http(fixtureValue.base, `/api/jobs/${failedJob.id}/retry`, {method: 'POST', token: fixtureValue.token, body: {}});
	assert.equal(retry.status, 202);
	assert.equal(jobFrom(retry).label, 'Retry: Update pkg-b in beta');
	await fixtureValue.server.whenIdle();
	const retriedState = await state(fixtureValue.base, fixtureValue.token);
	const retryJob = retriedState.jobs.find((job) => job.id === (retry.data as {job: {id: string}}).job.id);
	assert.equal(retryJob?.status, 'succeeded');

	const multi = await http(fixtureValue.base, '/api/update', {
		method: 'POST',
		token: fixtureValue.token,
		body: {
			selection: [
				{repository: 'alpha', id: '.:dependencies:pkg-a', target: '1.1.0'},
				{repository: 'beta', id: '.:dependencies:pkg-b', target: '1.1.0'},
			],
		},
	});
	assert.equal(multi.status, 409);
});

test('keeps defer rules file-managed while exposing local change inspection', async (context) => {
	const fixtureValue = await fixture(context);
	await fixtureValue.server.whenIdle();
	const before = await readFile(join(fixtureValue.root, 'dependency-maintainer.fleet.json'), 'utf8');
	assert.match(before, /"localPaths"/);
	const createDefer = await http(fixtureValue.base, '/api/defer', {
		method: 'POST',
		token: fixtureValue.token,
		body: {repository: 'alpha', package: 'pkg-a', project: '.', to: '>=2', reason: 'Wait for v2 compatibility.'},
	});
	assert.equal(createDefer.status, 404);
	const deleteDefer = await http(fixtureValue.base, '/api/defer', {
		method: 'DELETE',
		token: fixtureValue.token,
		body: {repository: 'alpha', index: 0},
	});
	assert.equal(deleteDefer.status, 404);
	assert.equal(await readFile(join(fixtureValue.root, 'dependency-maintainer.fleet.json'), 'utf8'), before);

	await writeFile(
		join(fixtureValue.root, 'alpha', 'package.json'),
		JSON.stringify({packageManager: 'npm@12', scripts: {verify: 'npm test'}}),
	);
	await mkdir(join(fixtureValue.root, 'alpha', 'test', 'fixtures', 'broken'), {recursive: true});
	await writeFile(join(fixtureValue.root, 'alpha', 'test', 'fixtures', 'broken', 'package.json'), JSON.stringify({private: true}));
	const preview = await http(fixtureValue.base, '/api/exclude/preview', {
		method: 'POST',
		token: fixtureValue.token,
		body: {repository: 'alpha', paths: ['test/fixtures']},
	});
	assert.equal(preview.status, 200);
	assert.deepEqual(preview.data, {
		repository: 'alpha',
		paths: ['test/fixtures'],
		current: {projects: 1, problems: 1},
		projected: {projects: 1, problems: 0},
		removedProjects: [],
		remainingProblems: [],
	});
	const emptyPreview = await http(fixtureValue.base, '/api/exclude/preview', {
		method: 'POST',
		token: fixtureValue.token,
		body: {repository: 'alpha', paths: []},
	});
	assert.equal(emptyPreview.status, 400);

	const invalidExclude = await http(fixtureValue.base, '/api/exclude', {
		method: 'POST',
		token: fixtureValue.token,
		body: {repository: 'alpha', path: '../outside'},
	});
	assert.equal(invalidExclude.status, 400);
	assert.match(String((invalidExclude.data as {error: string}).error), /Invalid exclusion path/);
	const rootExclude = await http(fixtureValue.base, '/api/exclude', {
		method: 'POST',
		token: fixtureValue.token,
		body: {repository: 'alpha', path: '.'},
	});
	assert.equal(rootExclude.status, 400);
	const skippedExclude = await http(fixtureValue.base, '/api/exclude', {
		method: 'POST',
		token: fixtureValue.token,
		body: {repository: 'skip', path: 'fixtures'},
	});
	assert.equal(skippedExclude.status, 409);
	const excluded = await http(fixtureValue.base, '/api/exclude', {
		method: 'POST',
		token: fixtureValue.token,
		body: {repository: 'alpha', path: 'test/fixtures/'},
	});
	assert.equal(excluded.status, 202);
	await fixtureValue.server.whenIdle();
	let current = await state(fixtureValue.base, fixtureValue.token);
	assert.deepEqual(current.repositories.find(({name}) => name === 'alpha')?.excludeRules, ['test/fixtures']);
	assert.ok(fixtureValue.scanCalls.at(-1)?.exclude.includes('test/fixtures'));
	const storedExclude = JSON.parse(await readFile(join(fixtureValue.root, 'dependency-maintainer.fleet.json'), 'utf8')) as {
		repositories: {scanOverrides: Record<string, {exclude: string[]}>};
	};
	assert.deepEqual(storedExclude.repositories.scanOverrides['alpha']?.exclude, ['test/fixtures']);

	const edited = await http(fixtureValue.base, '/api/exclude', {
		method: 'PUT',
		token: fixtureValue.token,
		body: {repository: 'alpha', previousPath: 'test/fixtures', path: 'test/fixtures/one'},
	});
	assert.equal(edited.status, 202);
	await fixtureValue.server.whenIdle();
	current = await state(fixtureValue.base, fixtureValue.token);
	assert.deepEqual(current.repositories.find(({name}) => name === 'alpha')?.excludeRules, ['test/fixtures/one']);
	const restored = await http(fixtureValue.base, '/api/exclude', {
		method: 'DELETE',
		token: fixtureValue.token,
		body: {repository: 'alpha', path: 'test/fixtures/one'},
	});
	assert.equal(restored.status, 202);
	await fixtureValue.server.whenIdle();
	current = await state(fixtureValue.base, fixtureValue.token);
	assert.deepEqual(current.repositories.find(({name}) => name === 'alpha')?.excludeRules, []);
	const unknownExclude = await http(fixtureValue.base, '/api/exclude', {
		method: 'DELETE',
		token: fixtureValue.token,
		body: {repository: 'alpha', path: 'missing'},
	});
	assert.equal(unknownExclude.status, 400);

	const changes = await http(fixtureValue.base, '/api/repositories/alpha/changes', {token: fixtureValue.token});
	assert.equal(changes.status, 200);
	assert.equal((changes.data as RepositoryChanges).diff, 'diff --git a/package-lock.json b/package-lock.json\n+updated');
	const readOnlyChanges = await http(fixtureValue.base, '/api/repositories/gamma/changes', {token: fixtureValue.token});
	assert.equal(readOnlyChanges.status, 409);
	const invalidEncoding = await http(fixtureValue.base, '/api/repositories/%E0%A4%A/changes', {token: fixtureValue.token});
	assert.equal(invalidEncoding.status, 400);
	fixtureValue.changesOverrides.set('alpha', () => {
		throw new Error('Not a git repository.');
	});
	const brokenChanges = await http(fixtureValue.base, '/api/repositories/alpha/changes', {token: fixtureValue.token});
	assert.equal(brokenChanges.status, 400);
	assert.match(String((brokenChanges.data as {error: string}).error), /Not a git repository/);
});

test('server shutdown cancels operations, aborts through its signal, and handles all-skipped inventories', async (context) => {
	const fixtureValue = await fixture(context, {allSkipped: true});
	await fixtureValue.server.whenIdle();
	const refresh = await http(fixtureValue.base, '/api/refresh', {method: 'POST', token: fixtureValue.token, body: {}});
	assert.equal(refresh.status, 409);
	assert.match(String((refresh.data as {error: string}).error), /No repositories/);
	await fixtureValue.server.close();
	await fixtureValue.server.close();

	const controller = new AbortController();
	const root = await temporary(context);
	await writeFile(join(root, 'dependency-maintainer.fleet.json'), JSON.stringify({discoveryRoots: []}));
	const config = await readFleetConfig(root, undefined);
	const gate = deferred<FleetRepository>();
	let scanStarted!: () => void;
	const started = new Promise<void>((ready) => {
		scanStarted = ready;
	});
	const server = await startDashboardServer({
		root,
		config,
		configPath: join(root, 'dependency-maintainer.fleet.json'),
		token: 'github-token',
		apiUrl: 'https://api.github.example',
		signal: controller.signal,
		dependencies: {
			listRepositories: () => Promise.resolve({owner: 'owner', repositories: [repository('alpha')]}),
			scanRepository: (_repo, scanOptions) => {
				scanStarted();
				return new Promise<FleetRepository>((resolve, reject) => {
					const abort = (): void => {
						reject(new Error('Interrupted.'));
					};
					scanOptions.signal.addEventListener('abort', abort, {once: true});
					if (scanOptions.signal.aborted) {
						abort();
					}
					void gate.promise.then(() => resolve(report('alpha')));
				});
			},
			updateRepository: () => Promise.resolve({changed: [], updates: []}),
			changes: () => Promise.resolve({repository: 'alpha', files: [], diff: ''}),
		},
	});
	await started;
	const queued = server.service.refresh();
	assert.equal(queued.status, 'queued');
	controller.abort();
	await server.whenIdle();
	await server.close();
	const snapshot = server.service.snapshot();
	assert.ok(snapshot.jobs.some((job) => job.status === 'cancelled'));
});

test('renderWebDashboard escapes its token and embeds a valid browser script', async () => {
	const html = renderWebDashboard('abc<&"');
	assert.match(html, /<meta name="dashboard-token" content="abc&lt;&amp;&quot;">/);
	assert.match(html, /\.release-cell > a \{[^}]*max-width: 20ch;[^}]*text-overflow: ellipsis;/);
	assert.match(html, /Refresh changed/);
	assert.match(html, /Refresh all/);
	assert.match(html, /Copy AI prompt/);
	assert.match(html, /Update selected/);
	assert.match(html, /Select CLI-compatible updates/);
	assert.match(html, /Manage exclusions/);
	assert.match(html, /data-action="preview-exclusions"/);
	assert.match(html, /\/api\/exclude\/preview/);
	assert.match(html, /Confirm dependency updates/);
	assert.match(html, /data-action="copy-repo-ai"/);
	assert.match(html, /data-action="copy-repo-cli"/);
	assert.match(html, /class="project-row"/);
	assert.match(html, /function projectStatus\(report, project\)/);
	assert.match(html, /id="repository-drawer"/);
	assert.match(html, /id="drawer-title"/);
	assert.match(html, /id="drawer-body"/);
	assert.match(html, /id="selection-details"/);
	assert.doesNotMatch(html, /Operation history/);
	assert.doesNotMatch(html, /id="jobs"/);
	assert.match(html, /<summary id="selection-summary"><\/summary>/);
	assert.match(html, /\.repo-table thead th \{ position: sticky; top: 0;/);
	assert.match(html, /body\.has-selection \.toolbar \{ position: fixed;/);
	assert.match(html, /<button type="button" class="metric" data-metric="ready"/);
	assert.match(html, /id="metric-git-blocked"/);
	assert.match(html, /id="repository-result-count"/);
	assert.match(html, /id="clear-filters"/);
	assert.match(html, /id="column-picker"/);
	assert.match(html, /<section class="toolbar" aria-label="Update selection" hidden>/);
	assert.match(html, /renderSortHeader\("Repository \/ Project", "name"/);
	assert.match(html, /renderSortHeader\("Updates", "updates", "num-cell"/);
	assert.doesNotMatch(html, /<th class="num-cell">Review<\/th>/);
	assert.doesNotMatch(html, /<th class="num-cell">Problems<\/th>/);
	assert.doesNotMatch(html, /\.toolbar \{ position: sticky;/);
	const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
	assert.doesNotThrow(() => new Script(script));

	const elements = new Map<string, Record<string, unknown>>();
	const element = (): Record<string, unknown> => ({
		content: '',
		checked: false,
		hidden: false,
		innerHTML: '',
		textContent: '',
		className: '',
		value: '',
		disabled: false,
		scrollTop: 0,
		addEventListener() {},
		focus() {},
		setAttribute() {},
		querySelector() {
			return null;
		},
		querySelectorAll() {
			return [];
		},
	});
	const document = {
		querySelector(selector: string) {
			const existing = elements.get(selector);
			if (existing) {
				return existing;
			}
			const created = element();
			elements.set(selector, created);
			return created;
		},
		querySelectorAll() {
			return [];
		},
		addEventListener() {},
	};
	const instrumented = script.replace(
		'\n\tstart();\n})();',
		'\n\tglobalThis.dashboardTest = { ' +
			'renderRepository: function(repo, jobs) { state = {repositories: [repo], jobs: jobs || []}; return renderRepository(repo); }, ' +
			'renderRepositoryRow: function(repo, jobs) { state = {repositories: [repo], jobs: jobs || []}; return renderRepositoryRow(repo); }, ' +
			'renderRepositoryDetails: function(repo, jobs) { state = {repositories: [repo], jobs: jobs || []}; renderRepositoryDetails(repo); return drawerBody.innerHTML; }, ' +
			'projectRows: function(repo) { state = {repositories: [repo], jobs: []}; return projectRows(repo); }, ' +
			'setProjectsExpanded: function(repo, value) { projectExpansion.set(repo.name, value); state = {repositories: [repo], jobs: []}; return projectRows(repo); }, ' +
			'updateSelections: function(repo) { state = {repositories: [repo], jobs: []}; return updateSelections(repo).length; }, ' +
			'openRepository: function(repo) { state = {repositories: [repo], jobs: []}; openRepositoryDetails(repo.name); }, ' +
			'selectRepository: function(repo, checked) { state = {repositories: [repo], jobs: []}; const input = new HTMLInputElement(); input.checked = checked; input.classList = {contains: function(name) { return name === "repo-select"; }}; input.dataset = {repository: repo.name}; handleRepositoryChange({target: input}); }, ' +
			'selectDependency: function(repo, id, checked) { state = {repositories: [repo], jobs: []}; const input = new HTMLInputElement(); input.checked = checked; input.classList = {contains: function(name) { return name === "update-select"; }}; input.dataset = {repository: repo.name, id: id}; handleRepositoryChange({target: input}); }, ' +
			'copyRepositoryPath: function(path) { state = {repositories: [], jobs: []}; const element = new Element(); element.dataset = {action: "copy-path", path: path}; handleRepositoryClick({target: element}); }, ' +
			'copyRepositoryLogs: function(job, repoName) { state = {repositories: [], jobs: [job]}; const element = new Element(); element.dataset = {action: "copy-logs", job: job.id, repository: repoName}; handleRepositoryClick({target: element}); }, ' +
			'orderRepositories: function(repos, jobs) { state = {repositories: repos, jobs: jobs || []}; statusFilter.value = "all"; gitStatusFilter.value = "all"; return applyFilters().map(function(repo) { return repo.name; }); }, ' +
			'filterRepositories: function(repos, filter) { state = {repositories: repos, jobs: []}; statusFilter.value = filter; gitStatusFilter.value = "all"; return applyFilters().map(function(repo) { return repo.name; }); }, ' +
			'filterRepositoriesByGit: function(repos, filter) { state = {repositories: repos, jobs: []}; statusFilter.value = "all"; gitStatusFilter.value = filter; return applyFilters().map(function(repo) { return repo.name; }); }, ' +
			'showInactiveCount: function(repos) { state = {repositories: repos, jobs: []}; updateHiddenRepositoryCount(); return hiddenRepositoryCount.textContent; }, ' +
			'setShowInactive: function(value) { showInactive = value; showInactiveInput.checked = value; persistShowInactivePreference(value); }, ' +
			'setShowLinked: function(value) { showLinked = value; }, ' +
			'renderProgress: function(job) { state = {repositories: [], jobs: [job]}; renderOperationProgress(); return operationProgressEl.innerHTML; }, ' +
			'acceptJob: function(currentJobs, incomingJob) { state = {repositories: [], jobs: currentJobs}; acceptQueuedJob({job: incomingJob}); return state.jobs; }, ' +
			'renderMetricsFor: function(repos, jobs) { state = {repositories: repos, jobs: jobs || []}; renderMetrics(); return {repositories: document.querySelector("#metric-repositories").textContent, ready: document.querySelector("#metric-ready").textContent, updates: document.querySelector("#metric-updates").textContent, review: document.querySelector("#metric-review").textContent, blocked: document.querySelector("#metric-blocked").textContent, errors: document.querySelector("#metric-errors").textContent, gitBlocked: document.querySelector("#metric-git-blocked").textContent}; }, ' +
			'sortRepositories: function(repos, key, direction) { state = {repositories: repos, jobs: []}; statusFilter.value = "all"; gitStatusFilter.value = "all"; searchInput.value = ""; sortKey = key; sortDirection = direction; return applyFilters().map(function(repo) { return repo.name; }); }, ' +
			'renderTable: function(repos, hidden) { state = {repositories: repos, jobs: []}; statusFilter.value = "all"; gitStatusFilter.value = "all"; searchInput.value = ""; sortKey = "name"; sortDirection = "asc"; hiddenColumns.clear(); (hidden || []).forEach(function(column) { hiddenColumns.add(column); }); renderRepositories(); return {html: repositoriesEl.innerHTML, count: repositoryCountEl.textContent, clearHidden: clearFiltersButton.hidden}; }, ' +
			'applyMetricFilterFor: function(repos, metric) { state = {repositories: repos, jobs: []}; statusFilter.value = "all"; gitStatusFilter.value = "all"; searchInput.value = ""; applyMetricFilter(metric); return {visible: (applyFilters() || []).map(function(repo) { return repo.name; }), status: statusFilter.value, git: gitStatusFilter.value, count: repositoryCountEl.textContent, clearHidden: clearFiltersButton.hidden}; }, ' +
			'confirmUpdate: function(repos, selections) { state = {repositories: repos, jobs: []}; openUpdateConfirmation(selections); return {title: modalTitle.textContent, body: modalBody.innerHTML, hidden: modal.hidden}; }, ' +
			'runScopedSelection: function(repos, filter, query, mode) { state = {repositories: repos, jobs: []}; selected = new Map(); statusFilter.value = filter || "all"; gitStatusFilter.value = "all"; searchInput.value = query || ""; handleFiltersChanged(); if (mode === "visible") { selectAll.checked = true; setVisibleFindingsSelection(true); } else if (mode === "fleet") { selectWholeFleet(); } else if (mode === "compatible") { selectCompatibleInView(); } syncSelection(); return {selected: selectedList().map(function(item) { return item.repository + ":" + item.id; }), visible: (applyFilters() || []).map(function(repo) { return repo.name; }), updateAll: updateAll.textContent, updateAllDisabled: updateAll.disabled, updateFleet: updateFleet.textContent, updateFleetHidden: updateFleet.hidden, updateFleetDisabled: updateFleet.disabled, selectAllChecked: selectAll.checked, selectFleetHidden: selectFleet.hidden, selectAllLabel: selectAllLabel.textContent, count: selectionCount.textContent, visibleUpdateCount: visibleUpdateSelections().length, fleetUpdateCount: updateSelections().length}; }, ' +
			'changeFilter: function(query) { searchInput.value = query || ""; statusFilter.value = "all"; gitStatusFilter.value = "all"; handleFiltersChanged(); return selectedList().map(function(item) { return item.repository + ":" + item.id; }); }, ' +
			'captureOpenDetails: function(container) { return captureOpenDetails(container); }, ' +
			'restoreOpenDetails: function(container, open) { restoreOpenDetails(container, open); }, ' +
			'captureFocus: function(container) { return captureFocus(container); }, ' +
			'restoreFocus: function(container, snapshot) { restoreFocus(container, snapshot); }, ' +
			'setActiveElement: function(element) { document.activeElement = element; } ' +
			'};\n})();',
	);
	class FakeInput {}
	class FakeElement {
		dataset: Record<string, string> = {};
		closest(selector: string): FakeElement | null {
			return selector === 'button[data-action]' ? this : null;
		}
	}
	let copiedPath = '';
	const storage = new Map<string, string>();
	const context = {
		document,
		window: {
			scrollY: 0,
			scrollTo() {},
			localStorage: {
				getItem(key: string) {
					return storage.get(key) ?? null;
				},
				setItem(key: string, value: string) {
					storage.set(key, value);
				},
			},
		},
		HTMLInputElement: FakeInput,
		Element: FakeElement,
		navigator: {
			clipboard: {
				writeText(value: string) {
					copiedPath = value;
					return Promise.resolve();
				},
			},
		},
		setInterval() {
			return 0;
		},
	};
	runInNewContext(instrumented, context);
	const dashboardTest = (
		context as {
			dashboardTest?: {
				renderRepository: (repo: unknown, jobs?: readonly unknown[]) => string;
				renderRepositoryRow: (repo: unknown, jobs?: readonly unknown[]) => string;
				renderRepositoryDetails: (repo: unknown, jobs?: readonly unknown[]) => string;
				projectRows: (repo: unknown) => string;
				setProjectsExpanded: (repo: unknown, value: boolean) => string;
				updateSelections: (repo: unknown) => number;
				openRepository: (repo: unknown) => void;
				selectRepository: (repo: unknown, checked: boolean) => void;
				selectDependency: (repo: unknown, id: string, checked: boolean) => void;
				copyRepositoryPath: (path: string) => void;
				copyRepositoryLogs: (job: unknown, repoName: string) => void;
				orderRepositories: (repos: readonly unknown[], jobs?: readonly unknown[]) => string[];
				filterRepositories: (repos: readonly unknown[], filter: string) => string[];
				filterRepositoriesByGit: (repos: readonly unknown[], filter: string) => string[];
				showInactiveCount: (repos: readonly unknown[]) => string;
				setShowInactive: (value: boolean) => void;
				setShowLinked: (value: boolean) => void;
				renderProgress: (job: unknown) => string;
				acceptJob: (
					currentJobs: readonly unknown[],
					incomingJob: unknown,
				) => {id: string; status: string; message: string; progress: {completed: number}}[];
				renderMetricsFor: (
					repos: readonly unknown[],
					jobs?: readonly unknown[],
				) => {
					repositories: string;
					ready: string;
					updates: string;
					review: string;
					blocked: string;
					errors: string;
					gitBlocked: string;
				};
				sortRepositories: (repos: readonly unknown[], key: string, direction: string) => string[];
				renderTable: (repos: readonly unknown[], hidden?: readonly string[]) => {html: string; count: string; clearHidden: boolean};
				applyMetricFilterFor: (
					repos: readonly unknown[],
					metric: string,
				) => {visible: string[]; status: string; git: string; count: string; clearHidden: boolean};
				confirmUpdate: (
					repos: readonly unknown[],
					selections: readonly {repository: string; id: string; target: string}[],
				) => {title: string; body: string; hidden: boolean};
				runScopedSelection: (
					repos: readonly unknown[],
					filter: string,
					query: string,
					mode: '' | 'visible' | 'fleet' | 'compatible',
				) => {
					selected: string[];
					visible: string[];
					updateAll: string;
					updateAllDisabled: boolean;
					updateFleet: string;
					updateFleetHidden: boolean;
					updateFleetDisabled: boolean;
					selectAllChecked: boolean;
					selectFleetHidden: boolean;
					selectAllLabel: string;
					count: string;
					visibleUpdateCount: number;
					fleetUpdateCount: number;
				};
				changeFilter: (query: string) => string[];
				captureOpenDetails: (container: unknown) => Set<string>;
				restoreOpenDetails: (container: unknown, open: ReadonlySet<string>) => void;
				captureFocus: (container: unknown) => unknown;
				restoreFocus: (container: unknown, snapshot: unknown) => void;
				setActiveElement: (element: unknown) => void;
			};
		}
	).dashboardTest;
	assert(dashboardTest);
	const drawerBodyStub = elements.get('#drawer-body');
	assert(drawerBodyStub);
	let drawerBodyWrites = 0;
	let drawerBodyHtml = '';
	Object.defineProperty(drawerBodyStub, 'innerHTML', {
		get: () => drawerBodyHtml,
		set: (value: string) => {
			drawerBodyHtml = value;
			drawerBodyWrites++;
		},
		configurable: true,
	});
	const linked: Finding = {
		id: '.:dependencies:internal',
		project: '.',
		section: 'dependencies',
		package: 'internal-package',
		declared: 'workspace:*',
		status: 'linked',
		reason: 'Local package link; not compared against the registry.',
	};
	const manual: Finding = {...update('manual-package'), status: 'manual', reason: 'No "verify" or "ci" script found.'};
	const unsupported: Finding = {
		id: '.:dependencies:xlsx',
		project: '.',
		section: 'dependencies',
		package: 'xlsx',
		declared: 'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz',
		status: 'unsupported',
		reason: 'Only registry packages with SemVer declarations are compared.',
	};
	const acknowledged: Finding = {...unsupported, status: 'acknowledged', reason: 'Official CDN distribution.'};
	const dashboardRepo = {
		name: 'sample',
		url: 'https://github.com/owner/sample',
		localPath: '/work/sample',
		localKind: 'discovered',
		localReady: true,
		private: false,
		archived: false,
		fork: false,
		writable: true,
		git: {
			ready: true,
			state: 'ready',
			branch: 'main',
			upstream: 'origin/main',
			ahead: 0,
			behind: 0,
			staged: 0,
			modified: 0,
			untracked: 0,
			summary: '',
			reason: '',
			suggestion: '',
		},
		busy: false,
		scannedAt: null,
		deferRules: [],
		excludeRules: ['test/fixtures'],
		report: report('sample', [update('ready-package')], {
			status: 'error',
			projects: [
				{
					path: '.',
					manager: 'pnpm',
					workspace: '.',
					lockfile: 'pnpm-lock.yaml',
					verify: ['pnpm', 'run', 'ci'],
					verifySource: 'ci',
					verifyWarning: 'No "verify" script found; using the "ci" script.',
					status: 'supported',
				},
			],
			findings: [update('ready-package'), linked, manual],
			problems: [
				problem({project: 'test/fixtures/one', code: 'unsupported-manager', message: 'No npm or pnpm manager evidence.'}),
				problem({project: 'test/fixtures/two', code: 'unsupported-manager', message: 'No npm or pnpm manager evidence.'}),
				problem({project: '.', code: 'package-scan-failed', message: 'ready-package: No matching locked version.'}),
			],
		}),
	};
	const scanningJob = {
		id: 'refresh-1',
		kind: 'refresh',
		status: 'running',
		repositoryNames: ['sample'],
		progress: {completed: 0, total: 1, current: 'sample', active: ['sample']},
	};
	const scanningBadge = />Scanning…</g;
	const pendingRowHtml = dashboardTest.renderRepositoryRow({...dashboardRepo, report: null, busy: true}, [scanningJob]);
	assert.equal(pendingRowHtml.match(scanningBadge)?.length, 1);
	const pendingDetailHtml = dashboardTest.renderRepository({...dashboardRepo, report: null, busy: true}, [scanningJob]);
	assert.equal(pendingDetailHtml.match(scanningBadge)?.length, 1);
	const busyReportRowHtml = dashboardTest.renderRepositoryRow({...dashboardRepo, busy: true}, [scanningJob]);
	assert.equal(busyReportRowHtml.match(scanningBadge)?.length, 1);
	assert.match(busyReportRowHtml, />Scan incomplete</);
	const rowHtml = dashboardTest.renderRepositoryRow(dashboardRepo);
	assert.match(rowHtml, /class="repository-row" data-repository="sample"/);
	assert.match(rowHtml, /class="repo-select"/);
	assert.match(rowHtml, /data-action="details" data-repository="sample"/);
	assert.doesNotMatch(rowHtml, />Details<\/button>/);
	assert.match(rowHtml, /class="col-release release-cell"/);
	assert.match(rowHtml, /class="col-branch"/);
	assert.match(rowHtml, /class="col-git git-cell"/);
	assert.match(rowHtml, /class="col-ci"/);
	assert.match(rowHtml, /class="col-working-copy"/);
	assert.match(rowHtml, /wc-discovered/);
	assert.match(rowHtml, /Scan incomplete/);
	assert.match(
		rowHtml,
		/class="num-cell attention-cell"><span class="attention-review" title="1 dependency requires manual review">1 review<\/span><span class="attention-sep"> · <\/span><span class="attention-problem" title="3 blocking problems">3 problems<\/span><\/td>/,
	);
	const releaseRowHtml = dashboardTest.renderRepositoryRow({
		...dashboardRepo,
		report: {
			...dashboardRepo.report,
			latestRelease: {
				tag: 'v1.2.3',
				url: 'https://github.example/release',
				publishedAt: null,
				commitsSince: 4,
				compareUrl: 'https://github.example/compare/v1.2.3...main',
			},
		},
	});
	assert.match(
		releaseRowHtml,
		/class="col-release release-cell"><a href="https:\/\/github\.example\/release" target="_blank" rel="noreferrer" title="v1\.2\.3">v1\.2\.3<\/a><span class="release-commits"><a href="https:\/\/github\.example\/compare\/v1\.2\.3\.\.\.main" target="_blank" rel="noreferrer" title="4 commits since v1\.2\.3">\+4<\/a><\/span><\/td>/,
	);
	const longReleaseRowHtml = dashboardTest.renderRepositoryRow({
		...dashboardRepo,
		report: {
			...dashboardRepo.report,
			latestRelease: {
				tag: 'static-airport-proximity-finder-git-f0bf9946d345f87b972f964ae86fa520b78e1a0a',
				url: 'https://github.example/release',
				publishedAt: null,
				commitsSince: 4,
				compareUrl: 'https://github.example/compare/long...main',
			},
		},
	});
	assert.match(
		longReleaseRowHtml,
		/<a href="https:\/\/github\.example\/release" target="_blank" rel="noreferrer" title="static-airport-proximity-finder-git-f0bf9946d345f87b972f964ae86fa520b78e1a0a">static-airport-proximity-finder-git-f0bf9946d345f87b972f964ae86fa520b78e1a0a<\/a>/,
	);
	const currentReleaseRowHtml = dashboardTest.renderRepositoryRow({
		...dashboardRepo,
		report: {
			...dashboardRepo.report,
			latestRelease: {
				tag: 'v1.2.3',
				url: 'https://github.example/release',
				publishedAt: null,
				commitsSince: 0,
				compareUrl: 'https://github.example/compare/v1.2.3...main',
			},
		},
	});
	assert.doesNotMatch(currentReleaseRowHtml, /class="release-commits"/);
	const blockedGit = {
		ready: false,
		state: 'ahead',
		branch: 'main',
		upstream: 'origin/main',
		ahead: 1,
		behind: 0,
		staged: 0,
		modified: 0,
		untracked: 0,
		summary: '1 unpushed commit',
		reason: 'Branch main has 1 unpushed commit relative to origin/main.',
		suggestion: 'Push or reconcile it first.',
	};
	const blockedRepo = {
		...dashboardRepo,
		git: blockedGit,
		report: {...dashboardRepo.report, status: 'updates', problems: [], findings: [update('ready-package')]},
	};
	const blockedRowHtml = dashboardTest.renderRepositoryRow(blockedRepo);
	assert.match(blockedRowHtml, />Updates available</);
	assert.doesNotMatch(blockedRowHtml, /Update blocked:/);
	assert.match(blockedRowHtml, /class="git-status git-status-blocked"[^>]*>1 unpushed<\/span>/);
	assert.match(blockedRowHtml, /title="Branch main has 1 unpushed commit relative to origin/);
	assert.match(blockedRowHtml, /Push or reconcile it first\."/);
	assert.match(blockedRowHtml, /<td class="col-branch">main<\/td><td class="col-git git-cell">/);
	assert.match(blockedRowHtml, /class="repo-select" disabled/);
	assert.equal(dashboardTest.updateSelections(blockedRepo), 0);
	const untrackedGit = {
		...blockedGit,
		ready: true,
		state: 'ready',
		ahead: 0,
		behind: 0,
		untracked: 2,
		summary: '',
		reason: '',
		suggestion: '',
	};
	const untrackedRepo = {...dashboardRepo, git: untrackedGit, report: {...dashboardRepo.report, status: 'updates', problems: []}};
	const untrackedRowHtml = dashboardTest.renderRepositoryRow(untrackedRepo);
	assert.match(untrackedRowHtml, /class="git-status git-status-warn"[^>]*>2 untracked<\/span>/);
	assert.match(untrackedRowHtml, /updates leave untracked files untouched/);
	assert.equal(dashboardTest.updateSelections(untrackedRepo), 1);
	const mixedGit = {
		...blockedGit,
		state: 'diverged',
		ahead: 2,
		behind: 1,
		staged: 1,
		modified: 2,
		untracked: 3,
		summary: '1 uncommitted change · 2 ahead, 1 behind origin/main',
		reason: 'Working tree has 1 uncommitted change. Branch main has diverged from origin/main: 2 unpushed commits and 1 incoming commit.',
		suggestion: 'Commit or stash them first. Push or reconcile the commits first.',
	};
	const mixedRowHtml = dashboardTest.renderRepositoryRow({...dashboardRepo, git: mixedGit});
	assert.match(
		mixedRowHtml,
		/class="git-status git-status-blocked"[^>]*>1 staged · 2 modified · 3 untracked · 2 unpushed · 1 behind<\/span>/,
	);
	assert.match(mixedRowHtml, /Working tree has 1 uncommitted change\. Branch main has diverged/);
	const blockedDetailHtml = dashboardTest.renderRepository(blockedRepo);
	assert.match(blockedDetailHtml, /Automatic updates temporarily unavailable/);
	assert.match(blockedDetailHtml, /Branch main has 1 unpushed commit relative to origin/);
	assert.match(blockedDetailHtml, /Push or reconcile it first\./);
	assert.match(blockedDetailHtml, /Local updates blocked/);
	assert.match(blockedDetailHtml, /data-action="update-repo" data-repository="sample" disabled title="Branch main has 1 unpushed commit/);
	assert.doesNotMatch(blockedDetailHtml, /data-action="update-one"/);
	const onDemandRowHtml = dashboardTest.renderRepositoryRow({
		...dashboardRepo,
		localKind: 'managed',
		localReady: false,
	});
	assert.match(onDemandRowHtml, /class="wc-badge wc-muted"[^>]*>On demand</);
	assert.match(onDemandRowHtml, /A local working copy will be created automatically on first update\./);
	assert.doesNotMatch(onDemandRowHtml, />Pending</);
	const hiddenLinkedHtml = dashboardTest.renderRepository(dashboardRepo);
	assert.doesNotMatch(hiddenLinkedHtml, /<details open>/);
	assert.doesNotMatch(hiddenLinkedHtml, /internal-package/);
	assert.match(hiddenLinkedHtml, /class="show-linked-toggle"/);
	assert.match(hiddenLinkedHtml, /Show linked dependencies \(1\)/);
	assert.match(hiddenLinkedHtml, /1 linked hidden/);
	assert.match(
		hiddenLinkedHtml,
		/<table class="outdated"><thead><tr><th class="select-cell"><label class="select-box" title="Select repository"><input type="checkbox" class="repo-select" aria-label="Select updates in sample" data-repository="sample">/,
	);
	assert.doesNotMatch(hiddenLinkedHtml, /class="select-label"/);
	assert.doesNotMatch(hiddenLinkedHtml, /class="project-select"/);
	assert.doesNotMatch(hiddenLinkedHtml, /Root project/);
	assert.match(
		hiddenLinkedHtml,
		/<p class="repo-path"><button type="button" class="copy-path" data-action="copy-path" data-path="\/work\/sample" title="Copy path" aria-label="Copy path \/work\/sample"><code>\/work\/sample<\/code><\/button><\/p>/,
	);
	assert.match(
		hiddenLinkedHtml,
		/<p class="repo-url"><span class="muted">GitHub<\/span> <a href="https:\/\/github.com\/owner\/sample" rel="noreferrer">https:\/\/github.com\/owner\/sample<\/a><button type="button" class="copy-path" data-action="copy-path" data-path="https:\/\/github.com\/owner\/sample" title="Copy GitHub URL" aria-label="Copy GitHub URL https:\/\/github.com\/owner\/sample">Copy URL<\/button><\/p>/,
	);
	assert.doesNotMatch(hiddenLinkedHtml, /View on GitHub/);
	assert.match(hiddenLinkedHtml, /Discovered working copy<\/span>/);
	assert.match(hiddenLinkedHtml, /pnpm · workspace root \. · pnpm-lock\.yaml/);
	assert.match(hiddenLinkedHtml, /Scan incomplete \(3 blocking diagnostics\)/);
	assert.match(hiddenLinkedHtml, /No npm or pnpm manager evidence\..*2 locations/);
	assert.match(hiddenLinkedHtml, /Review exclusion…/);
	assert.match(hiddenLinkedHtml, /Manage exclusions/);
	assert.match(hiddenLinkedHtml, /fallback auto-detected from ci script/);
	assert.match(hiddenLinkedHtml, /Repository<\/span>/);
	assert.match(hiddenLinkedHtml, /<code>test\/fixtures<\/code>/);
	assert.match(hiddenLinkedHtml, /3 blocking diagnostics/);
	assert.match(hiddenLinkedHtml, /<span class="action action-update">Compatible<\/span>/);
	assert.doesNotMatch(hiddenLinkedHtml, /class="row-blocker"/);
	const configuredHtml = dashboardTest.renderRepository({
		...dashboardRepo,
		excludeRules: [],
		configuration: {
			localConfig: 'dependency-maintainer.config.json',
			description: 'Repository with intentional test fixtures.',
			skip: null,
			discovery: {value: {mode: 'workspace', respectGitignore: true, includeNestedRepositories: false}, origin: 'repository'},
			verify: {command: ['pnpm', 'run', 'verify'], origin: 'repository'},
			verifyByProject: [],
			verifyIgnored: false,
			excludes: [{pattern: 'test/fixtures/local', origin: 'repository'}],
			defers: [{rule: {package: 'typescript', to: '>=7', reason: 'Wait for tooling.'}, origin: 'repository'}],
			acknowledgements: [
				{
					rule: {package: 'xlsx', declared: unsupported.declared, reason: 'Official CDN distribution.'},
					origin: 'repository',
				},
			],
		},
	});
	assert.match(configuredHtml, /Effective configuration/);
	assert.match(configuredHtml, /Repository with intentional test fixtures\./);
	assert.match(configuredHtml, /dependency-maintainer\.config\.json/);
	assert.match(configuredHtml, /<code>workspace<\/code> <span class="scope-badge">Repository<\/span>/);
	assert.match(configuredHtml, /test\/fixtures\/local<\/code> <span class="scope-badge">Repository config<\/span>/);
	assert.match(
		configuredHtml,
		/typescript<\/code> deferred to <code>&gt;=7<\/code>: Wait for tooling\. <span class="scope-badge">Repository config<\/span>/,
	);
	assert.match(
		configuredHtml,
		/xlsx<\/code> declared as <code>https:\/\/cdn\.sheetjs\.com\/xlsx-0\.20\.3\/xlsx-0\.20\.3\.tgz<\/code>: Official CDN distribution\. <span class="scope-badge">Repository<\/span>/,
	);
	const acknowledgedHtml = dashboardTest.renderRepository({
		...dashboardRepo,
		report: {
			...dashboardRepo.report,
			status: 'clean',
			problems: [],
			findings: [acknowledged],
			totals: {...dashboardRepo.report.totals, outdated: 0, eligible: 0, review: 0, unsupported: 0},
		},
	});
	assert.match(acknowledgedHtml, /<strong>0<\/strong><small>Review<\/small>/);
	assert.match(acknowledgedHtml, /<span class="action action-acknowledged">Acknowledged<\/span>/);
	assert.doesNotMatch(acknowledgedHtml, /Automatic updates unavailable/);
	const localSkippedHtml = dashboardTest.renderRepository({
		...dashboardRepo,
		configuration: {
			localConfig: 'dependency-maintainer.config.json',
			description: 'Configuration repository.',
			skip: {reason: 'Configuration and benchmark fixtures only.', origin: 'repository'},
			discovery: {value: {mode: 'auto', respectGitignore: true, includeNestedRepositories: false}, origin: 'global'},
			verify: {command: null, origin: 'default'},
			verifyByProject: [],
			verifyIgnored: false,
			excludes: [],
			defers: [],
			acknowledgements: [],
		},
		report: {...dashboardRepo.report, status: 'skipped', reason: 'Configuration and benchmark fixtures only.', problems: []},
	});
	assert.match(localSkippedHtml, />Skipped</);
	assert.match(localSkippedHtml, /Configuration and benchmark fixtures only\./);
	assert.match(localSkippedHtml, /data-action="refresh" data-repository="sample"/);
	assert.doesNotMatch(localSkippedHtml, /data-action="refresh" data-repository="sample" disabled/);
	dashboardTest.setShowLinked(true);
	const shownLinkedHtml = dashboardTest.renderRepository(dashboardRepo);
	assert.match(shownLinkedHtml, /class="show-linked-toggle" checked/);
	assert.match(shownLinkedHtml, /internal-package/);
	dashboardTest.setShowLinked(false);
	const readyHtml = dashboardTest.renderRepository({
		...dashboardRepo,
		report: {...dashboardRepo.report, status: 'updates', problems: []},
	});
	assert.doesNotMatch(readyHtml, /<details open>/);
	assert.match(readyHtml, /Update repository/);
	assert.doesNotMatch(readyHtml, /Update project/);
	assert.match(readyHtml, /1 compatible update ready to apply/);
	assert.doesNotMatch(readyHtml, /Scan problems/);
	const upToDateHtml = dashboardTest.renderRepository({
		...dashboardRepo,
		report: {...dashboardRepo.report, status: 'clean', problems: [], findings: [linked]},
	});
	assert.doesNotMatch(upToDateHtml, /Automatic updates unavailable/);
	assert.doesNotMatch(upToDateHtml, /No compatible automatic updates are available/);
	assert.match(
		upToDateHtml,
		/<button type="button" class="primary" data-action="update-repo" data-repository="sample" disabled title="No eligible automatic updates\.">Update repository<\/button>/,
	);
	const reviewOnlyHtml = dashboardTest.renderRepository({
		...dashboardRepo,
		report: {...dashboardRepo.report, status: 'review', problems: [], findings: [manual]},
	});
	assert.match(reviewOnlyHtml, /Automatic updates unavailable/);
	assert.match(reviewOnlyHtml, /No automatic updates are ready: 1 dependency requires review\./);
	const unsupportedReviewHtml = dashboardTest.renderRepository({
		...dashboardRepo,
		report: {
			...dashboardRepo.report,
			status: 'review',
			problems: [],
			findings: [unsupported],
			totals: {...dashboardRepo.report.totals, eligible: 0, review: 1, unsupported: 1},
		},
	});
	assert.match(unsupportedReviewHtml, /<strong>1<\/strong><small>Review<\/small>/);
	assert.match(unsupportedReviewHtml, /No automatic updates are ready: 1 dependency requires review\./);
	assert.match(unsupportedReviewHtml, /1 review/);
	const pendingHtml = dashboardTest.renderRepository({...dashboardRepo, report: null});
	assert.doesNotMatch(pendingHtml, /<details open>/);
	const multiProjectHtml = dashboardTest.renderRepository({
		...dashboardRepo,
		report: {
			...dashboardRepo.report,
			projects: [
				...dashboardRepo.report.projects,
				{
					path: 'packages/app',
					manager: 'pnpm',
					workspace: '.',
					lockfile: 'pnpm-lock.yaml',
					verify: ['pnpm', 'run', 'verify'],
					verifySource: 'verify',
				},
			],
			findings: [
				...dashboardRepo.report.findings,
				{...update('app-package'), id: 'packages/app:dependencies:app-package', project: 'packages/app'},
			],
		},
	});
	assert.match(multiProjectHtml, /<h4>Root project<\/h4>/);
	assert.match(multiProjectHtml, /<h4>packages\/app<\/h4>/);
	assert.doesNotMatch(multiProjectHtml, /class="project-select"/);
	assert.doesNotMatch(multiProjectHtml, /Update project/);
	assert.match(multiProjectHtml, /Update repository/);
	const projectsHtml = dashboardTest.setProjectsExpanded(
		{
			...dashboardRepo,
			name: 'projects-sample',
			report: {
				...dashboardRepo.report,
				projects: [
					...dashboardRepo.report.projects,
					{
						path: 'packages/app',
						manager: 'pnpm',
						workspace: '.',
						lockfile: 'pnpm-lock.yaml',
						verify: ['pnpm', 'run', 'verify'],
						verifySource: 'verify',
						status: 'supported',
					},
					{
						path: 'packages/legacy',
						manager: null,
						workspace: null,
						lockfile: null,
						verify: null,
						status: 'unsupported',
					},
				],
				problems: [
					...dashboardRepo.report.problems,
					problem({project: 'packages/legacy', code: 'unsupported-manager', message: 'No npm or pnpm manager evidence.'}),
				],
			},
		},
		true,
	);
	assert.match(projectsHtml, /class="project-row" data-repository="projects-sample" data-project="packages\/app"/);
	assert.match(projectsHtml, /class="project-row" data-repository="projects-sample" data-project="packages\/legacy"/);
	assert.match(projectsHtml, /data-project="packages\/legacy".*No npm\/pnpm project/);
	assert.match(projectsHtml, /data-project="packages\/legacy".*No npm or pnpm manager evidence\./);
	const multiProject = {
		...dashboardRepo,
		name: 'actionable-sample',
		report: {
			...dashboardRepo.report,
			projects: [
				...dashboardRepo.report.projects,
				{
					path: 'packages/app',
					manager: 'pnpm',
					workspace: '.',
					lockfile: 'pnpm-lock.yaml',
					verify: ['pnpm', 'run', 'verify'],
					verifySource: 'verify',
					status: 'supported',
				},
			],
		},
	};
	const actionableRowHtml = dashboardTest.renderRepositoryRow(multiProject);
	assert.match(actionableRowHtml, /class="project-toggle"[^>]*aria-expanded="false"/);
	assert.match(actionableRowHtml, /data-action="toggle-projects" data-repository="actionable-sample"/);
	assert.match(
		actionableRowHtml,
		/class="repo-open"[^>]*>actionable-sample<\/button><button type="button" class="project-toggle"[^>]*aria-expanded="false"/,
	);
	assert.equal(dashboardTest.projectRows(multiProject), '');
	const expandedActionableProjects = dashboardTest.setProjectsExpanded(multiProject, true);
	assert.match(expandedActionableProjects, /data-project="packages\/app"/);
	assert.match(dashboardTest.renderRepositoryRow(multiProject), /class="project-toggle"[^>]*aria-expanded="true"/);
	const cleanMultiProject = {
		...multiProject,
		name: 'clean-sample',
		report: {...multiProject.report, status: 'clean', findings: [], problems: []},
	};
	const cleanRowHtml = dashboardTest.renderRepositoryRow(cleanMultiProject);
	assert.match(cleanRowHtml, /class="project-toggle"[^>]*aria-expanded="false"/);
	assert.match(cleanRowHtml, /Show projects in clean-sample/);
	assert.equal(dashboardTest.projectRows(cleanMultiProject), '');
	const expandedCleanProjects = dashboardTest.setProjectsExpanded(cleanMultiProject, true);
	assert.match(expandedCleanProjects, /class="project-row" data-repository="clean-sample" data-project="packages\/app"/);
	assert.match(dashboardTest.renderRepositoryRow(cleanMultiProject), /class="project-toggle"[^>]*aria-expanded="true"/);
	const unsupportedDetailHtml = dashboardTest.renderRepository({
		...dashboardRepo,
		report: {
			...dashboardRepo.report,
			projects: [
				...dashboardRepo.report.projects,
				{
					path: 'packages/legacy',
					manager: null,
					workspace: null,
					lockfile: null,
					verify: null,
					status: 'unsupported',
				},
			],
			problems: [
				...dashboardRepo.report.problems,
				problem({project: 'packages/legacy', code: 'unsupported-manager', message: 'No npm or pnpm manager evidence.'}),
			],
		},
	});
	assert.match(unsupportedDetailHtml, /<h4>packages\/legacy<\/h4>/);
	assert.match(unsupportedDetailHtml, /no manager · not scanned/);
	assert.match(unsupportedDetailHtml, /Not scanned: No npm or pnpm manager evidence\./);
	const operationBase = {
		id: 'job-failed',
		kind: 'update',
		label: 'Update 1 dependency in sample',
		status: 'failed',
		repositoryNames: ['sample'],
		findingIds: ['.:dependencies:ready-package'],
		createdAt: '2026-12-30T08:00:00.000Z',
		startedAt: '2026-12-30T08:00:01.000Z',
		finishedAt: '2026-12-30T08:00:02.000Z',
		progress: {completed: 1, total: 1, current: null, active: []},
		message: 'Updated 0 dependencies; 1 repository(ies) failed.',
		logs: ['! sample: pnpm run exited with 1.\\nstdout diagnostic: oxlint rule failed'],
		result: {
			updated: 0,
			changedFiles: [],
			failures: [
				{
					repository: 'sample',
					message: 'pnpm run exited with 1.\nstdout diagnostic: oxlint rule failed\nstderr diagnostic: wrapper lifecycle',
				},
			],
		},
	};
	const failedDetails = dashboardTest.renderRepositoryDetails(dashboardRepo, [operationBase]);
	assert.match(failedDetails, /class="repository-operation operation-failed"/);
	assert.match(failedDetails, /<pre>stdout diagnostic: oxlint rule failed\nstderr diagnostic: wrapper lifecycle<\/pre>/);
	assert.match(failedDetails, /data-action="retry-job" data-job="job-failed"/);
	assert.match(failedDetails, /Operation logs \(1\)/);
	assert.match(failedDetails, /data-action="copy-logs" data-job="job-failed" data-repository="sample">Copy logs<\/button>/);
	const succeededDetails = dashboardTest.renderRepositoryDetails(dashboardRepo, [
		{
			...operationBase,
			id: 'job-succeeded',
			status: 'succeeded',
			message: 'Updated 1 dependencies in 1 repository(ies).',
			logs: ['sample: updated ready-package 1.0.0 -> 1.1.0'],
			result: {updated: 1, changedFiles: [{repository: 'sample', path: 'package-lock.json'}], failures: []},
		},
	]);
	assert.match(succeededDetails, /class="repository-operation operation-succeeded"/);
	assert.match(succeededDetails, /Changed: <code>package-lock\.json<\/code>/);
	assert.doesNotMatch(succeededDetails, /data-action="retry-job"/);
	const activeDetails = dashboardTest.renderRepositoryDetails(dashboardRepo, [
		{...operationBase, id: 'job-active', status: 'running', result: null, finishedAt: null, message: 'Updating sample...'},
	]);
	assert.match(activeDetails, /<progress max="1" value="1"/);
	assert.match(activeDetails, /data-action="cancel-job" data-job="job-active"/);
	assert.doesNotMatch(
		dashboardTest.renderRepositoryDetails(dashboardRepo, [
			{...operationBase, id: 'initial', kind: 'refresh', label: 'Initial refresh', status: 'succeeded', result: null},
		]),
		/class="repository-operation/,
	);
	const repositoryInputs = elements.get('#repositories');
	const drawerInputs = elements.get('#drawer-body');
	assert(repositoryInputs && drawerInputs);
	type InputStub = {dataset: Record<string, string>; checked: boolean; indeterminate: boolean; disabled: boolean};
	const inputStub = (dataset: Record<string, string>): InputStub => ({dataset, checked: false, indeterminate: false, disabled: false});
	const rowSelect = inputStub({repository: 'sample'});
	const drawerSelect = inputStub({repository: 'sample'});
	const updateSelect = inputStub({repository: 'sample', id: '.:dependencies:ready-package'});
	const manualSelect = inputStub({repository: 'sample', id: '.:dependencies:manual-package'});
	repositoryInputs['querySelectorAll'] = (selector: string) => (selector === '.repo-select' ? [rowSelect] : []);
	drawerInputs['querySelectorAll'] = (selector: string) =>
		selector === '.repo-select' ? [drawerSelect] : selector === '.update-select' ? [updateSelect, manualSelect] : [];
	const selectionDetails = elements.get('#selection-details');
	const selectionSummary = elements.get('#selection-summary');
	const selectionHint = elements.get('#selection-hint');
	assert(selectionDetails && selectionSummary && selectionHint);
	dashboardTest.openRepository(dashboardRepo);
	dashboardTest.selectRepository(dashboardRepo, true);
	assert.equal(updateSelect.checked, true);
	assert.equal(manualSelect.checked, true);
	assert.equal(rowSelect.checked, true);
	assert.equal(drawerSelect.checked, true);
	assert.equal(rowSelect.indeterminate, false);
	assert.equal(selectionDetails['hidden'], false);
	assert.equal(selectionSummary['textContent'], '1 requires review · CLI commands unavailable');
	assert.match(String(selectionHint['textContent']), /Manual-review selections/);
	assert.match(String(selectionHint['textContent']), /Update action/);
	dashboardTest.selectRepository(dashboardRepo, false);
	assert.equal(updateSelect.checked, false);
	assert.equal(manualSelect.checked, false);
	assert.equal(rowSelect.checked, false);
	assert.equal(selectionDetails['hidden'], true);
	dashboardTest.copyRepositoryPath('/work/sample');
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(copiedPath, '/work/sample');
	assert.equal(elements.get('#notice')?.['textContent'], 'Copied to clipboard.');
	dashboardTest.copyRepositoryLogs(
		{...operationBase, id: 'job-logs', logs: ['sample: first line', 'other: ignored', '! sample: failed line']},
		'sample',
	);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(copiedPath, 'sample: first line\n! sample: failed line');
	assert.equal(elements.get('#notice')?.['textContent'], 'Copied to clipboard.');
	dashboardTest.selectDependency(dashboardRepo, '.:dependencies:ready-package', true);
	assert.equal(updateSelect.checked, true);
	assert.equal(manualSelect.checked, false);
	assert.equal(rowSelect.checked, false);
	assert.equal(rowSelect.indeterminate, true);
	assert.equal(drawerSelect.indeterminate, true);
	const versionHtml = dashboardTest.renderRepository({
		...dashboardRepo,
		report: {...dashboardRepo.report, status: 'updates', problems: [], findings: [update('ready-package')]},
	});
	assert.match(versionHtml, /<span class="version">1\.0\.0 → 1\.1\.0<\/span>/);
	assert.match(versionHtml, /<span class="candidate">latest 2\.0\.0<\/span>/);
	const confirmation = dashboardTest.confirmUpdate(
		[dashboardRepo],
		[{repository: 'sample', id: '.:dependencies:ready-package', target: '1.1.0'}],
	);
	assert.equal(confirmation.hidden, false);
	assert.equal(confirmation.title, 'Confirm dependency updates');
	assert.match(confirmation.body, /committed as <code>chore\(deps\): update dependencies<\/code> and pushed/);
	assert.match(confirmation.body, /branch <code>main<\/code>/);
	assert.match(confirmation.body, /push fails after a verified commit, that commit remains local for retry/);
	assert.doesNotMatch(confirmation.body, /remain uncommitted|temporary copy/i);
	const scopedAlpha = {
		...dashboardRepo,
		name: 'alpha-scope',
		report: {...dashboardRepo.report, status: 'updates', problems: [], findings: [update('pkg-a')]},
	};
	const scopedBeta = {
		...dashboardRepo,
		name: 'beta-scope',
		report: {...dashboardRepo.report, status: 'updates', problems: [], findings: [update('pkg-b')]},
	};
	const visibleScope = dashboardTest.runScopedSelection([scopedAlpha, scopedBeta], 'all', 'alpha', 'visible');
	assert.deepEqual([...visibleScope.visible], ['alpha-scope']);
	assert.deepEqual([...visibleScope.selected], ['alpha-scope:.:dependencies:pkg-a']);
	assert.equal(visibleScope.updateAll, 'Update visible (1)');
	assert.equal(visibleScope.updateAllDisabled, false);
	assert.equal(visibleScope.updateFleet, 'Update whole fleet (2)');
	assert.equal(visibleScope.updateFleetHidden, false);
	assert.equal(visibleScope.updateFleetDisabled, false);
	assert.equal(visibleScope.selectAllLabel, 'Select visible');
	assert.equal(visibleScope.selectAllChecked, true);
	assert.equal(visibleScope.selectFleetHidden, false);
	assert.match(visibleScope.count, /1 selected · 1 ready to update/);
	assert.equal(visibleScope.visibleUpdateCount, 1);
	assert.equal(visibleScope.fleetUpdateCount, 2);
	const fleetScope = dashboardTest.runScopedSelection([scopedAlpha, scopedBeta], 'all', 'alpha', 'fleet');
	assert.deepEqual([...fleetScope.selected], ['alpha-scope:.:dependencies:pkg-a', 'beta-scope:.:dependencies:pkg-b']);
	assert.match(fleetScope.count, /2 selected · 1 outside current view · 2 ready to update/);
	assert.equal(fleetScope.selectFleetHidden, false);
	assert.deepEqual([...dashboardTest.changeFilter('alpha')], ['alpha-scope:.:dependencies:pkg-a']);
	const unfilteredScope = dashboardTest.runScopedSelection([scopedAlpha, scopedBeta], 'all', '', '');
	assert.equal(unfilteredScope.updateAll, 'Update all (2)');
	assert.equal(unfilteredScope.updateFleetHidden, true);
	assert.equal(unfilteredScope.selectAllLabel, 'Select all');
	assert.equal(unfilteredScope.selectFleetHidden, true);
	const openDetails = {
		querySelectorAll(selector: string) {
			return selector === 'details[data-detail-key]' ? this.details : [];
		},
		details: [{open: true, dataset: {detailKey: 'finding:sample:ready-package'}}],
	};
	const capturedOpenDetails = dashboardTest.captureOpenDetails(openDetails);
	const restoredDetail = {open: false, dataset: {detailKey: 'finding:sample:ready-package'}};
	dashboardTest.restoreOpenDetails({querySelectorAll: () => [restoredDetail]}, capturedOpenDetails);
	assert.equal(restoredDetail.open, true);
	const oldFocusButton = {tagName: 'BUTTON', id: '', className: '', dataset: {action: 'refresh', repository: 'sample'}, type: 'button'};
	let restoredFocus: unknown = null;
	const newFocusButton = {
		...oldFocusButton,
		dataset: {...oldFocusButton.dataset},
		focus(options?: unknown) {
			restoredFocus = options;
		},
	};
	const focusContainer = {
		contains(candidate: unknown) {
			return candidate === oldFocusButton;
		},
		querySelectorAll(selector: string) {
			return selector === 'BUTTON' ? [newFocusButton] : [];
		},
	};
	dashboardTest.setActiveElement(oldFocusButton);
	const focusSnapshot = dashboardTest.captureFocus(focusContainer);
	dashboardTest.setActiveElement(null);
	dashboardTest.restoreFocus(focusContainer, focusSnapshot);
	assert.equal((restoredFocus as {preventScroll?: boolean} | null)?.preventScroll, true);
	const cacheJob = {
		...operationBase,
		id: 'cache-job',
		status: 'succeeded',
		repositoryNames: ['sample'],
		result: {updated: 1, changedFiles: [{repository: 'sample', path: 'cache-file.json'}], failures: []},
		logs: ['sample: cached line'],
	};
	const beforeCacheRender = drawerBodyWrites;
	dashboardTest.renderRepositoryDetails(dashboardRepo, [cacheJob]);
	const afterFirstCacheRender = drawerBodyWrites;
	assert.equal(afterFirstCacheRender, beforeCacheRender + 1);
	dashboardTest.renderRepositoryDetails(dashboardRepo, [cacheJob]);
	assert.equal(drawerBodyWrites, afterFirstCacheRender);
	const orderedRepos = [
		{...dashboardRepo, name: 'alpha-clean', report: {...dashboardRepo.report, status: 'clean'}},
		{...dashboardRepo, name: 'beta-error', report: {...dashboardRepo.report, status: 'error'}},
		{...dashboardRepo, name: 'charlie-updates', report: {...dashboardRepo.report, status: 'updates'}},
		{...dashboardRepo, name: 'delta-review', report: {...dashboardRepo.report, status: 'review'}},
		{...dashboardRepo, name: 'echo-clean', report: {...dashboardRepo.report, status: 'clean'}},
		{...dashboardRepo, name: 'foxtrot-skipped', report: {...dashboardRepo.report, status: 'skipped'}},
		{...dashboardRepo, name: 'golf-unsupported', report: {...dashboardRepo.report, status: 'unsupported'}},
		{...dashboardRepo, name: 'hotel-pending', report: null},
	];
	const expectedVisibleOrder = ['alpha-clean', 'beta-error', 'charlie-updates', 'delta-review', 'echo-clean', 'hotel-pending'];
	const expectedOrder = [
		'alpha-clean',
		'beta-error',
		'charlie-updates',
		'delta-review',
		'echo-clean',
		'foxtrot-skipped',
		'golf-unsupported',
		'hotel-pending',
	];
	assert.deepEqual(dashboardTest.orderRepositories(orderedRepos), expectedVisibleOrder);
	assert.deepEqual(
		dashboardTest.orderRepositories(orderedRepos, [{id: 'active', kind: 'refresh', status: 'running', repositoryNames: ['alpha-clean']}]),
		expectedVisibleOrder,
	);
	assert.equal(dashboardTest.showInactiveCount(orderedRepos), '(2)');
	assert.deepEqual(dashboardTest.filterRepositories(orderedRepos, 'skipped'), ['foxtrot-skipped']);
	assert.deepEqual(dashboardTest.filterRepositories(orderedRepos, 'unsupported'), ['golf-unsupported']);
	const gitFilterRepos = [
		{...dashboardRepo, name: 'alpha-clean'},
		{...dashboardRepo, name: 'beta-untracked', git: untrackedGit},
		{...dashboardRepo, name: 'charlie-modified', git: {...blockedGit, state: 'uncommitted', ahead: 0, modified: 1}},
		{...dashboardRepo, name: 'delta-unpushed', git: blockedGit},
		{...dashboardRepo, name: 'echo-behind', git: {...blockedGit, state: 'behind', ahead: 0, behind: 2}},
		{...dashboardRepo, name: 'foxtrot-diverged', git: {...blockedGit, state: 'diverged', ahead: 1, behind: 1}},
		{
			...dashboardRepo,
			name: 'golf-unavailable',
			git: {
				...blockedGit,
				ready: false,
				state: 'unavailable',
				ahead: 0,
				behind: 0,
				summary: 'Cannot fetch origin/main',
				reason: 'Could not refresh origin/main: failed.',
			},
		},
	];
	assert.deepEqual(
		dashboardTest.filterRepositoriesByGit(gitFilterRepos, 'all'),
		gitFilterRepos.map((repo) => repo.name),
	);
	assert.deepEqual(dashboardTest.filterRepositoriesByGit(gitFilterRepos, 'untracked'), ['beta-untracked']);
	assert.deepEqual(dashboardTest.filterRepositoriesByGit(gitFilterRepos, 'uncommitted'), ['charlie-modified']);
	assert.deepEqual(dashboardTest.filterRepositoriesByGit(gitFilterRepos, 'unpushed'), ['delta-unpushed', 'foxtrot-diverged']);
	assert.deepEqual(dashboardTest.filterRepositoriesByGit(gitFilterRepos, 'behind'), ['echo-behind', 'foxtrot-diverged']);
	assert.deepEqual(dashboardTest.filterRepositoriesByGit(gitFilterRepos, 'diverged'), ['foxtrot-diverged']);
	assert.deepEqual(dashboardTest.filterRepositoriesByGit(gitFilterRepos, 'clean'), ['alpha-clean']);
	assert.deepEqual(dashboardTest.filterRepositoriesByGit(gitFilterRepos, 'attention'), [
		'charlie-modified',
		'delta-unpushed',
		'echo-behind',
		'foxtrot-diverged',
		'golf-unavailable',
	]);
	dashboardTest.setShowInactive(true);
	assert.equal(storage.get('dependency-maintainer.showInactiveRepositories'), 'true');
	assert.deepEqual(dashboardTest.orderRepositories(orderedRepos), expectedOrder);
	dashboardTest.setShowInactive(false);
	assert.equal(storage.get('dependency-maintainer.showInactiveRepositories'), 'false');
	assert.deepEqual(dashboardTest.orderRepositories(orderedRepos), expectedVisibleOrder);
	const startedAt = new Date(Date.now() - 12_000).toISOString();
	const progressJob = {
		id: 'job-1',
		kind: 'refresh',
		label: 'Initial refresh',
		status: 'running',
		repositoryNames: ['alpha', 'beta'],
		findingIds: [],
		createdAt: startedAt,
		startedAt,
		finishedAt: null,
		progress: {completed: 1, total: 2, current: 'beta', active: ['beta']},
		message: 'Refreshing beta...',
		logs: [],
		result: null,
	};
	const progressHtml = dashboardTest.renderProgress(progressJob);
	assert.match(progressHtml, /Initial refresh/);
	assert.match(progressHtml, /1 \/ 2 repositories · 50%/);
	assert.match(progressHtml, /Elapsed <span class="elapsed"[^>]*>12s<\/span>/);
	assert.match(progressHtml, /ETA <span class="eta"[^>]*data-completed="1" data-total="2">1[23]s<\/span>/);
	assert.match(progressHtml, /Currently scanning: beta/);
	assert.match(progressHtml, /data-action="cancel-job"/);
	assert.match(progressHtml, /<details class="operation-details" data-detail-key="operation:job-1">/);
	assert.match(progressHtml, /<progress max="2" value="1"/);
	const updateProgressHtml = dashboardTest.renderProgress({
		...progressJob,
		kind: 'update',
		label: 'Update pkg-a in alpha',
		repositoryNames: ['alpha'],
		progress: {completed: 0, total: 1, current: 'alpha', active: ['alpha']},
		message: 'Updating alpha...',
		logs: Array.from({length: 12}, (_, index) => `alpha: line-${String(index + 1).padStart(2, '0')}`),
	});
	assert.match(updateProgressHtml, /aria-label="Live command output"/);
	assert.doesNotMatch(updateProgressHtml, /line-01/);
	assert.doesNotMatch(updateProgressHtml, /line-02/);
	assert.match(updateProgressHtml, /line-03/);
	assert.match(updateProgressHtml, /line-12/);
	assert.doesNotMatch(updateProgressHtml, /Updating alpha\.\.\./);
	const estimatingHtml = dashboardTest.renderProgress({
		...progressJob,
		progress: {completed: 0, total: 54, current: 'alpha', active: ['alpha']},
	});
	assert.match(estimatingHtml, /0 \/ 54 repositories · 0%/);
	assert.match(estimatingHtml, /ETA <span class="eta"[^>]*data-completed="0" data-total="54">calculating…<\/span>/);
	const finishedJob = {
		...progressJob,
		id: 'job-2',
		label: 'Completed refresh',
		status: 'succeeded',
		finishedAt: new Date().toISOString(),
		progress: {completed: 2, total: 2, current: null, active: []},
		message: 'Refreshed 2 repository(ies).',
	};
	const alphaReadyRepo = {
		...dashboardRepo,
		name: 'alpha-ready',
		report: {...dashboardRepo.report, status: 'updates', problems: [], findings: [update('pkg-a')]},
	};
	const betaGitBlockedRepo = {
		...dashboardRepo,
		name: 'beta-git-blocked',
		git: blockedGit,
		report: {...dashboardRepo.report, status: 'updates', problems: [], findings: [update('pkg-b')]},
	};
	const gammaReviewRepo = {
		...dashboardRepo,
		name: 'gamma-review',
		report: {...dashboardRepo.report, status: 'review', problems: [], findings: [manual]},
	};
	const deltaWaitingRepo = {
		...dashboardRepo,
		name: 'delta-waiting',
		report: {
			...dashboardRepo.report,
			status: 'clean',
			problems: [],
			findings: [{...update('pkg-waiting'), status: 'blocked', target: '2.0.0'}],
		},
	};
	const epsilonErrorRepo = {
		...dashboardRepo,
		name: 'epsilon-error',
		report: {...dashboardRepo.report, status: 'error', problems: [], findings: []},
	};
	const metricRepos = [alphaReadyRepo, betaGitBlockedRepo, gammaReviewRepo, deltaWaitingRepo, epsilonErrorRepo];
	const metrics = dashboardTest.renderMetricsFor(metricRepos, [progressJob]);
	assert.deepEqual(
		{...metrics},
		{
			repositories: '5',
			ready: '1',
			updates: '2',
			review: '1',
			blocked: '1',
			errors: '1',
			gitBlocked: '1',
		},
	);
	const table = dashboardTest.renderTable(metricRepos, ['release', 'git']);
	assert.equal(table.count, 'Showing 5 of 5 repositories');
	assert.equal(table.clearHidden, true);
	assert.match(table.html, /<table class="repo-table hide-release hide-git">/);
	assert.match(
		table.html,
		/aria-sort="ascending"><button type="button" class="sort-button" data-action="sort" data-sort="name">Repository \/ Project<span class="sort-indicator" aria-hidden="true">↑<\/span>/,
	);
	assert.match(table.html, /class="sort-button" data-action="sort" data-sort="updates"/);
	assert.doesNotMatch(table.html, />Details<\/button>/);
	const readyMetric = dashboardTest.applyMetricFilterFor(metricRepos, 'ready');
	assert.deepEqual([...readyMetric.visible], ['alpha-ready']);
	assert.equal(readyMetric.status, 'ready');
	assert.equal(readyMetric.git, 'all');
	assert.equal(readyMetric.count, 'Showing 1 of 5 repositories');
	assert.equal(readyMetric.clearHidden, false);
	const gitMetric = dashboardTest.applyMetricFilterFor(metricRepos, 'git');
	assert.deepEqual([...gitMetric.visible], ['beta-git-blocked']);
	assert.equal(gitMetric.status, 'all');
	assert.equal(gitMetric.git, 'attention');
	const allMetric = dashboardTest.applyMetricFilterFor(metricRepos, 'all');
	assert.deepEqual([...allMetric.visible], ['alpha-ready', 'beta-git-blocked', 'delta-waiting', 'epsilon-error', 'gamma-review']);
	assert.equal(allMetric.count, 'Showing 5 of 5 repositories');
	assert.equal(allMetric.clearHidden, true);
	const zetaTwo = {
		...dashboardRepo,
		name: 'zeta-two',
		report: report('zeta-two', [update('pkg-one'), update('pkg-two')]),
	};
	const alphaOne = {
		...dashboardRepo,
		name: 'alpha-one',
		report: report('alpha-one', [update('pkg-one')]),
	};
	assert.deepEqual([...dashboardTest.sortRepositories([zetaTwo, alphaOne], 'name', 'asc')], ['alpha-one', 'zeta-two']);
	assert.deepEqual([...dashboardTest.sortRepositories([zetaTwo, alphaOne], 'name', 'desc')], ['zeta-two', 'alpha-one']);
	assert.deepEqual([...dashboardTest.sortRepositories([zetaTwo, alphaOne], 'updates', 'desc')], ['zeta-two', 'alpha-one']);
	assert.deepEqual([...dashboardTest.sortRepositories([zetaTwo, alphaOne], 'updates', 'asc')], ['alpha-one', 'zeta-two']);
	const cancelledJob = {...finishedJob, id: 'job-4', status: 'cancelled', message: 'Cancelled.'};
	const staleCancelResponse = {...progressJob, id: 'job-4', message: 'Cancelling...'};
	const afterStaleCancel = dashboardTest.acceptJob([cancelledJob], staleCancelResponse);
	assert.equal(afterStaleCancel[0]?.status, 'cancelled');
	assert.equal(afterStaleCancel[0]?.message, 'Cancelled.');
	const advancedJob = {...progressJob, id: 'job-5', progress: {completed: 3, total: 5, current: 'gamma', active: ['gamma']}};
	const staleQueuedResponse = {
		...progressJob,
		id: 'job-5',
		status: 'queued',
		progress: {completed: 0, total: 5, current: null, active: []},
	};
	assert.equal(dashboardTest.acceptJob([advancedJob], staleQueuedResponse)[0]?.progress.completed, 3);
	const queuedJob = {...staleQueuedResponse, id: 'job-6'};
	assert.equal(dashboardTest.acceptJob([], queuedJob)[0]?.status, 'queued');
});
