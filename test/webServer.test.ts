import {strict as assert} from 'node:assert';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {request as httpRequest} from 'node:http';
import {basename, join} from 'node:path';
import {Script} from 'node:vm';

import {test, type TestContext} from 'vitest';
import {z} from 'zod';

import {UpdateFailureError} from '../src/apply.js';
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
import {isUpdate, type Update} from '../src/scan.js';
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
		readonly defaultMinimumReleaseAge?: number;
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
		...(options.defaultMinimumReleaseAge === undefined ? {} : {defaultMinimumReleaseAge: options.defaultMinimumReleaseAge}),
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
	assert.match(html, /repo-select/);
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
	const alpha = current.repositories.find(({name}) => name === 'alpha');
	assert.ok(alpha?.scannedAt);
	assert.equal(alpha.releasesCheckedAt, alpha.scannedAt);
	assert.equal(current.repositories.find(({name}) => name === 'skip')?.releasesCheckedAt, null);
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
	await readUntil(/Check alpha for new releases/);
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
	assert.equal(allJob.label, 'Check all repositories for new releases');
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
	assert.equal(jobFrom(retryCancelled).label, 'Retry: Check alpha for new releases');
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
	assert.equal(changedJob.label, 'Rescan changed inputs');
	await fixtureValue.server.whenIdle();
	const first = (await state(fixtureValue.base, fixtureValue.token)).jobs.find((job) => job.id === changedJob.id);
	assert.deepEqual(first?.refresh, {mode: 'changed', checked: 5, refreshed: 3, unchanged: 2, failed: 0});
	assert.match(
		first?.message ?? '',
		/5 repositories checked for input changes · 3 rescanned and checked for releases · 2 unchanged \(release check skipped\) · 0 failed/,
	);
	assert.equal(
		first?.logs.filter(
			(line) => line === 'beta: inputs unchanged (release check skipped)' || line === 'gamma: inputs unchanged (release check skipped)',
		).length,
		2,
	);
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
	assert.equal(jobFrom(all).label, 'Check all repositories for new releases');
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
	assert.ok(afterReload.repositories.every((entry) => entry.releasesCheckedAt !== null));
	assert.equal(scanCalls.filter((name) => name === 'alpha').length, 2);
	assert.equal(scanCalls.filter((name) => name === 'beta').length, 1);
	assert.equal(scanCalls.filter((name) => name === 'gamma').length, 1);

	failListing = true;
	const failed = server.service.refresh();
	await server.whenIdle();
	const failedJob = server.service.snapshot().jobs.find((job) => job.id === failed.id);
	assert.equal(failedJob?.status, 'failed');
	assert.match(failedJob?.logs.join('\n') ?? '', /GitHub listing failed/);
	assert.equal(failedJob?.failures[0]?.stage, 'discovery');
	assert.match(failedJob?.failures[0]?.message ?? '', /GitHub listing failed/);
	assert.equal(failedJob?.failures[0]?.exitCode, null);
	assert.equal(failedJob?.failures[0]?.failedCommand, null);
	assert.equal(failedJob?.failures[0]?.output, '');
	assert.equal(failedJob?.failures[0]?.outputTruncated, false);
	assert.equal(failedJob?.failures[0]?.logsTruncated, false);
	assert.equal(failedJob?.failures[0]?.selections.length, 0);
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
		throw new UpdateFailureError('pnpm run verify exited with 1.\nVerification rejected the update.', {
			stage: 'verification',
			failedCommand: 'pnpm run verify',
			exitCode: 1,
			output: 'Verification rejected the update.\nGITHUB_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwxyz',
			outputTruncated: true,
		});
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
	const failureDetail = failed?.failures[0];
	assert(failureDetail);
	assert.equal(failed?.result?.failures[0]?.stage, 'verification');
	assert.equal(failureDetail.stage, 'verification');
	assert.equal(failureDetail.failedCommand, 'pnpm run verify');
	assert.equal(failureDetail.exitCode, 1);
	assert.equal(failureDetail.outputTruncated, true);
	assert.match(failureDetail.output, /Verification rejected/);
	assert.deepEqual(failureDetail.selections, [
		{
			id: '.:dependencies:pkg-b',
			project: '.',
			section: 'dependencies',
			package: 'pkg-b',
			declared: '^1.0.0',
			current: '1.0.0',
			target: '1.1.0',
			replacement: '^1.1.0',
		},
	]);
	assert.equal(failureDetail.workingCopy?.path, join(fixtureValue.root, 'beta'));
	assert.deepEqual(failureDetail.workingCopy?.files, ['package-lock.json']);
	assert.match(failureDetail.workingCopy?.diff ?? '', /diff --git/);
	assert.equal(failureDetail.workingCopy?.git?.branch, 'main');
	assert.equal(failureDetail.environment.platform, process.platform);
	assert.equal(failureDetail.environment.nodeVersion, process.version);
	assert.match(failureDetail.environment.packageManager ?? '', /npm/);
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

test('records diagnostic context for generic update failures and repository refresh failures', async (context) => {
	const fixtureValue = await fixture(context);
	await fixtureValue.server.whenIdle();
	fixtureValue.updateOverrides.set('beta', () => {
		throw new Error('pnpm install --lockfile-only exited with 1.\nERR_PNPM\n… tail truncated');
	});
	fixtureValue.changesOverrides.set('beta', () => {
		throw new Error('Working-copy inspection unavailable.');
	});
	const response = await http(fixtureValue.base, '/api/update', {
		method: 'POST',
		token: fixtureValue.token,
		body: {selection: [{repository: 'beta', id: '.:dependencies:pkg-b', target: '1.1.0'}]},
	});
	assert.equal(response.status, 202);
	const job = jobFrom(response);
	await fixtureValue.server.whenIdle();
	const afterUpdate = await state(fixtureValue.base, fixtureValue.token);
	const failedJob = afterUpdate.jobs.find((item) => item.id === job.id);
	const failure = failedJob?.failures[0];
	assert(failure);
	assert.equal(failedJob?.status, 'failed');
	assert.equal(failedJob?.logsTruncated, false);
	assert.equal(failure.stage, 'installation');
	assert.equal(failure.failedCommand, 'pnpm install --lockfile-only');
	assert.equal(failure.exitCode, 1);
	assert.match(failure.output, /ERR_PNPM/);
	assert.equal(failure.outputTruncated, true);
	assert.deepEqual(failure.workingCopy?.files, []);
	assert.equal(failure.workingCopy?.diff, '');
	assert.equal(failure.selections[0]?.package, 'pkg-b');
	assert.match(failure.logs.join('\n'), /ERR_PNPM/);

	fixtureValue.scanOverrides.set('beta', () => {
		throw new Error('Repository discovery failed for local path /work/beta');
	});
	const refreshResponse = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		body: {repository: 'beta'},
	});
	assert.equal(refreshResponse.status, 202);
	const refreshJob = jobFrom(refreshResponse);
	await fixtureValue.server.whenIdle();
	const afterRefresh = await state(fixtureValue.base, fixtureValue.token);
	const failedRefresh = afterRefresh.jobs.find((item) => item.id === refreshJob.id);
	assert.equal(failedRefresh?.status, 'failed');
	assert.equal(failedRefresh?.result, null);
	assert.equal(failedRefresh?.failures[0]?.stage, 'discovery');
	assert.match(failedRefresh?.failures[0]?.message ?? '', /Repository discovery failed/);
	assert.equal(failedRefresh?.failures[0]?.repository, 'beta');
	assert.deepEqual(failedRefresh?.failures[0]?.selections, []);
	assert.equal(failedRefresh?.failures[0]?.workingCopy?.path, join(fixtureValue.root, 'beta'));
});

test('captures truncated logs and diffs, failure stage variants, and unavailable working copies', async (context) => {
	const fixtureValue = await fixture(context);
	await fixtureValue.server.whenIdle();
	fixtureValue.changesOverrides.set('beta', () => ({
		repository: 'beta',
		files: ['package.json', 'package-lock.json'],
		diff: `diff --git a/package.json b/package.json\n${'x'.repeat(40_100)}`,
	}));
	fixtureValue.updateOverrides.set('beta', (options) => {
		options.onOutput?.('   ');
		for (let index = 0; index < 510; index++) {
			options.onOutput?.(`line-${String(index)}`);
		}
		options.onOutput?.('x'.repeat(1200));
		throw new Error('Verification timed out after 60s.');
	});
	const response = await http(fixtureValue.base, '/api/update', {
		method: 'POST',
		token: fixtureValue.token,
		body: {selection: [{repository: 'beta', id: '.:dependencies:pkg-b', target: '1.1.0'}]},
	});
	assert.equal(response.status, 202);
	const job = jobFrom(response);
	await fixtureValue.server.whenIdle();
	const afterUpdate = await state(fixtureValue.base, fixtureValue.token);
	const failedJob = afterUpdate.jobs.find((item) => item.id === job.id);
	const failure = failedJob?.failures[0];
	assert(failure);
	assert.equal(failedJob?.logsTruncated, true);
	assert.equal(failedJob?.logs.length, 501);
	assert.equal(failure.logsTruncated, true);
	assert.equal(failure.outputTruncated, true);
	assert.equal(failure.stage, 'verification');
	assert.equal(failure.exitCode, null);
	assert.equal(failure.workingCopy?.diffTruncated, true);
	assert.match(failure.workingCopy?.diff ?? '', /\[diff truncated\]/);
	assert.match(failure.logs.join('\n'), /x{1000}…/);

	const variants: readonly [string, string][] = [
		['Commit failed in a hook.', 'commit'],
		['Push rejected by remote.', 'push'],
		['Discovery failed while reading package files.', 'discovery'],
		['Scan failed unexpectedly.', 'scan'],
		['Something unrelated broke.', 'update'],
	];
	for (const [message, expectedStage] of variants) {
		fixtureValue.updateOverrides.set('beta', () => {
			throw new Error(message);
		});
		const variantResponse = await http(fixtureValue.base, '/api/update', {
			method: 'POST',
			token: fixtureValue.token,
			body: {selection: [{repository: 'beta', id: '.:dependencies:pkg-b', target: '1.1.0'}]},
		});
		assert.equal(variantResponse.status, 202);
		const variantJob = jobFrom(variantResponse);
		await fixtureValue.server.whenIdle();
		const variantState = await state(fixtureValue.base, fixtureValue.token);
		const variantFailure = variantState.jobs.find((item) => item.id === variantJob.id)?.failures[0];
		assert(variantFailure);
		assert.equal(variantFailure.stage, expectedStage);
		assert.equal(variantFailure.failedCommand, null);
		assert.equal(variantFailure.exitCode, null);
		assert.equal(variantFailure.output, '');
	}

	fixtureValue.scanOverrides.set('missing', () => {
		throw new Error('Scan failed for missing checkout.');
	});
	const missingRefresh = await http(fixtureValue.base, '/api/refresh', {
		method: 'POST',
		token: fixtureValue.token,
		body: {repository: 'missing'},
	});
	assert.equal(missingRefresh.status, 202);
	const missingJob = jobFrom(missingRefresh);
	await fixtureValue.server.whenIdle();
	const afterMissing = await state(fixtureValue.base, fixtureValue.token);
	const missingFailure = afterMissing.jobs.find((item) => item.id === missingJob.id)?.failures[0];
	assert(missingFailure);
	assert.equal(missingFailure.stage, 'scan');
	assert.equal(missingFailure.workingCopy?.ready, false);
	assert.equal(missingFailure.workingCopy?.path, join(fixtureValue.root, 'missing'));
});

test('validates direct service operations and records update warning and cancellation paths', async (context) => {
	const fixtureValue = await fixture(context, {defaultMinimumReleaseAge: 100});
	await fixtureValue.server.whenIdle();
	const service = fixtureValue.server.service;
	await assert.rejects(() => service.previewExclusions('skip', ['x']), /skipped/);
	await assert.rejects(() => service.previewExclusions('alpha', []), /at least one/i);
	await assert.rejects(() => service.previewExclusions('missing', ['x']), /unavailable/);
	await assert.rejects(() => service.previewExclusions('alpha', ['../outside']), Error);
	await assert.rejects(() => service.exclude('skip', ['x']), /skipped/);
	await assert.rejects(() => service.exclude('alpha', []), /at least one/i);
	await assert.rejects(() => service.exclude('alpha', '../outside'), Error);
	await assert.rejects(() => service.replaceExclude('skip', 'a', 'b'), /skipped/);
	await assert.rejects(() => service.removeExclude('skip', 'a'), /skipped/);
	await assert.rejects(() => service.changes('missing'), /unavailable/i);
	await assert.rejects(() => service.changes('gamma'), /not been created|unavailable|Managed/i);
	fixtureValue.changesOverrides.set('alpha', () => {
		throw new Error('Change inspection failed.');
	});
	await assert.rejects(() => service.changes('alpha'), /Change inspection failed/);

	fixtureValue.updateOverrides.set('alpha', () => {
		const withoutCurrent = {...update('pkg-a')};
		Reflect.deleteProperty(withoutCurrent, 'current');
		return {changed: [], updates: [withoutCurrent]};
	});
	fixtureValue.scanOverrides.set('alpha', () => report('alpha', [update('pkg-a')], {status: 'error', reason: null}));
	const first = await http(fixtureValue.base, '/api/update', {
		method: 'POST',
		token: fixtureValue.token,
		body: {selection: [{repository: 'alpha', id: '.:dependencies:pkg-a', target: '1.1.0'}]},
	});
	assert.equal(first.status, 202);
	await fixtureValue.server.whenIdle();
	const firstJob = (await state(fixtureValue.base, fixtureValue.token)).jobs.find((job) => job.id === jobFrom(first).id);
	assert.match(firstJob?.logs.join('\n') ?? '', /pkg-a \? -> 1\.1\.0/);
	assert.match(firstJob?.logs.join('\n') ?? '', /updated, but refresh reported a scan problem/);

	fixtureValue.updateOverrides.set('alpha', () => ({changed: [], updates: [update('pkg-a')]}));
	fixtureValue.scanOverrides.set('alpha', () => {
		throw new Error('Rescan exploded.');
	});
	const second = await http(fixtureValue.base, '/api/update', {
		method: 'POST',
		token: fixtureValue.token,
		body: {selection: [{repository: 'alpha', id: '.:dependencies:pkg-a', target: '1.1.0'}]},
	});
	assert.equal(second.status, 202);
	await fixtureValue.server.whenIdle();
	const secondJob = (await state(fixtureValue.base, fixtureValue.token)).jobs.find((job) => job.id === jobFrom(second).id);
	assert.match(secondJob?.logs.join('\n') ?? '', /automatic refresh failed: Rescan exploded/);

	const started = deferred<void>();
	fixtureValue.updateOverrides.set('beta', (options) => {
		started.resolve();
		return new Promise((_resolve, reject) => {
			options.signal.addEventListener(
				'abort',
				() => {
					reject(new Error('Interrupted.'));
				},
				{once: true},
			);
		});
	});
	const pending = await http(fixtureValue.base, '/api/update', {
		method: 'POST',
		token: fixtureValue.token,
		body: {selection: [{repository: 'beta', id: '.:dependencies:pkg-b', target: '1.1.0'}]},
	});
	assert.equal(pending.status, 202);
	const pendingJob = jobFrom(pending);
	await started.promise;
	const cancelled = await http(fixtureValue.base, `/api/jobs/${pendingJob.id}/cancel`, {
		method: 'POST',
		token: fixtureValue.token,
		body: {},
	});
	assert.equal(cancelled.status, 202);
	await fixtureValue.server.whenIdle();
	const cancelledState = await state(fixtureValue.base, fixtureValue.token);
	const cancelledJob = cancelledState.jobs.find((job) => job.id === pendingJob.id);
	assert.equal(cancelledJob?.status, 'cancelled');
	assert.equal(cancelledJob?.failures.length, 0);

	fixtureValue.updateOverrides.set('alpha', (options) => ({
		changed: [],
		updates: options.selections.map((selection) => ({
			...update(selection.id.includes('pkg-a') ? 'pkg-a' : 'pkg-b'),
			id: selection.id,
			target: selection.target ?? '1.1.0',
		})),
	}));
	fixtureValue.updateOverrides.set('beta', (options) => ({
		changed: [],
		updates: options.selections.map((selection) => ({
			...update(selection.id.includes('pkg-a') ? 'pkg-a' : 'pkg-b'),
			id: selection.id,
			target: selection.target ?? '1.1.0',
		})),
	}));
	fixtureValue.scanOverrides.clear();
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
	assert.equal(multi.status, 202);
	assert.equal(jobFrom(multi).label, 'Update 2 dependencies across 2 repositories');
	await fixtureValue.server.whenIdle();
});

test('records a job-level failure when reloading an empty fleet fails', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'dependency-maintainer.fleet.json'), JSON.stringify({discoveryRoots: []}));
	const config = await readFleetConfig(root, undefined);
	let failListing = false;
	const server = await startDashboardServer({
		root,
		config,
		configPath: join(root, 'dependency-maintainer.fleet.json'),
		token: 'github-token',
		apiUrl: 'https://api.github.example',
		dependencies: {
			listRepositories: () => {
				if (failListing) {
					return Promise.reject(new Error('Empty fleet listing failed.'));
				}
				return Promise.resolve({owner: 'owner', repositories: []});
			},
			scanRepository: () => Promise.reject(new Error('Unused.')),
			ensureWorkingCopy: () => Promise.reject(new Error('Unused.')),
			updateRepository: () => Promise.reject(new Error('Unused.')),
			changes: () => Promise.reject(new Error('Unused.')),
		},
	});
	context.onTestFinished(async () => {
		await server.close();
	});
	await server.whenIdle();
	failListing = true;
	const job = server.service.refresh();
	await server.whenIdle();
	const failed = server.service.snapshot().jobs.find((entry) => entry.id === job.id);
	const failure = failed?.failures[0];
	assert(failure);
	assert.equal(failed?.status, 'failed');
	assert.equal(failure.repository, 'fleet');
	assert.equal(failure.stage, 'discovery');
	assert.equal(failure.workingCopy, null);
	assert.equal(failure.environment.packageManager, null);
	assert.deepEqual(failure.selections, []);
	assert.deepEqual(failed?.result, null);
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

test('renderWebDashboard escapes its token and embeds a valid browser script', () => {
	const html = renderWebDashboard('abc<&"');
	assert.match(html, /<meta name="dashboard-token" content="abc&lt;&amp;&quot;">/);
	assert.match(html, /\.release-cell > a \{[^}]*max-width: 20ch;[^}]*text-overflow: ellipsis;/);
	assert.match(html, /Rescan changed inputs/);
	assert.match(html, /Check all for new releases/);
	assert.match(html, /Last checked for new releases/);
	assert.match(html, /Check for new releases/);
	assert.match(html, /Copy AI prompt/);
	assert.match(html, /Update selected/);
	assert.match(html, /Select CLI-compatible updates/);
	assert.match(html, /Manage exclusions/);
	assert.match(html, /preview-exclusions/);
	assert.match(html, /\/api\/exclude\/preview/);
	assert.match(html, /Confirm dependency updates/);
	assert.match(html, /copy-repo-ai/);
	assert.match(html, /copy-repo-cli/);
	assert.match(html, /project-row/);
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
	assert.match(html, /<section class="toolbar" aria-label="Update selection" hidden(?:="")?>/);
	assert.match(html, /sort-button/);
	assert.match(html, /data-sort/);
	assert.doesNotMatch(html, /<th class="num-cell">Review<\/th>/);
	assert.doesNotMatch(html, /<th class="num-cell">Problems<\/th>/);
	assert.doesNotMatch(html, /\.toolbar \{ position: sticky;/);
	const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
	assert.doesNotThrow(() => new Script(script));
});
