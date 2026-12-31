import {strict as assert} from 'node:assert';
import {execFile, spawn} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

import {test, type TestContext} from 'vitest';
import {z} from 'zod';

import {temporary} from './temporary.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const packageName = 'serve-fixture';

type Closable = {
	close: (callback: (error?: Error) => void) => unknown;
	closeAllConnections?: () => void;
};

function close(server: Closable): Promise<void> {
	server.closeAllConnections?.();
	return new Promise<void>((closed, reject) => {
		server.close((error) => {
			if (error) {
				reject(error);
			} else {
				closed();
			}
		});
	});
}

async function listen(server: ReturnType<typeof createServer>): Promise<string> {
	server.listen(0, '127.0.0.1');
	await new Promise<void>((ready, reject) => {
		server.once('listening', ready);
		server.once('error', reject);
	});
	const address = server.address();
	assert(address && typeof address !== 'string');
	return `http://127.0.0.1:${address.port}`;
}

const OLD_RELEASE = '2024-01-01T00:00:00.000Z';

async function fixtureRegistry(context: TestContext): Promise<{readonly url: string; readonly publish: () => void}> {
	const versions = ['1.0.0', '1.1.0', '2.0.0'];
	const root = await temporary(context);
	const blobs = new Map<string, Buffer>();
	for (const version of versions) {
		const directory = join(root, version);
		const folder = join(directory, 'package');
		await mkdir(folder, {recursive: true});
		await writeFile(join(folder, 'package.json'), JSON.stringify({name: packageName, version}));
		const archive = join(directory, 'fixture.tgz');
		await exec('tar', ['-czf', archive, '-C', directory, 'package']);
		blobs.set(version, await readFile(archive));
	}
	let available = versions.slice(0, 1);
	let url = '';
	const server = createServer((request, response) => {
		const version = request.url?.match(/^\/tarball\/([\d.]+)\.tgz$/u)?.[1];
		const blob = version === undefined ? undefined : blobs.get(version);
		if (blob) {
			response.writeHead(200, {'content-type': 'application/octet-stream'}).end(blob);
		} else if (request.url === `/${packageName}`) {
			const metadata = {
				name: packageName,
				'dist-tags': {latest: available.at(-1)},
				versions: Object.fromEntries(
					available.map((item) => [item, {name: packageName, version: item, dist: {tarball: `${url}/tarball/${item}.tgz`}}]),
				),
				time: Object.fromEntries(available.map((item) => [item, OLD_RELEASE])),
			};
			response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(metadata));
		} else {
			response.writeHead(404).end();
		}
	});
	url = await listen(server);
	context.onTestFinished(() => close(server));
	return {
		url,
		publish: () => {
			available = versions;
		},
	};
}

async function githubServer(context: TestContext, repoName: string): Promise<string> {
	const repositories = [
		{
			name: repoName,
			full_name: `serve-owner/${repoName}`,
			private: false,
			archived: false,
			disabled: false,
			fork: false,
			default_branch: 'main',
			pushed_at: '2026-01-01T00:00:00Z',
			html_url: `https://github.example/serve-owner/${repoName}`,
			clone_url: `file:///unused/${repoName}`,
		},
	];
	const server = createServer((request, response) => {
		const path = (request.url ?? '').split('?')[0];
		if (path === '/user') {
			response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({login: 'serve-owner'}));
		} else if (path === '/user/repos') {
			response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(repositories));
		} else {
			response.writeHead(404).end();
		}
	});
	const url = await listen(server);
	context.onTestFinished(() => close(server));
	return url;
}

const stateSchema = z.object({
	owner: z.string(),
	repositories: z.array(
		z.object({
			name: z.string(),
			writable: z.boolean(),
			git: z
				.object({
					ready: z.boolean(),
					state: z.string(),
					branch: z.string().nullable(),
					upstream: z.string().nullable(),
					ahead: z.number(),
					behind: z.number(),
					summary: z.string(),
					reason: z.string(),
					suggestion: z.string(),
				})
				.nullable(),
			deferRules: z.array(z.object({package: z.string(), to: z.string(), reason: z.string()})),
			report: z
				.object({
					findings: z.array(
						z.object({
							id: z.string(),
							package: z.string(),
							status: z.string(),
							current: z.string().optional(),
							target: z.string().optional(),
						}),
					),
					problems: z.array(z.unknown()),
				})
				.nullable(),
		}),
	),
	jobs: z.array(
		z.object({
			id: z.string(),
			label: z.string(),
			status: z.string(),
			result: z
				.object({
					updated: z.number(),
					changedFiles: z.array(z.object({repository: z.string(), path: z.string()})),
				})
				.nullable(),
		}),
	),
});
type State = z.output<typeof stateSchema>;

async function waitFor<T>(check: () => Promise<T | null>, timeoutMs = 30_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	let lastError: unknown;
	while (Date.now() < deadline) {
		try {
			const result = await check();
			if (result !== null) {
				return result;
			}
		} catch (error) {
			lastError = error;
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	const detail = lastError instanceof Error ? lastError.message : JSON.stringify(lastError);
	throw new Error(`Timed out waiting for serve state${detail === undefined ? '' : `: ${detail}`}`);
}

function parseJson(data: string): unknown {
	return z.unknown().parse(JSON.parse(data));
}

test('fleet serve scans a mapped local checkout, updates, refreshes, persists defer rules, and inspects changes', async (context) => {
	const registry = await fixtureRegistry(context);
	const repoRoot = await temporary(context);
	const cacheRoot = await temporary(context);
	await writeFile(join(repoRoot, '.npmrc'), `registry=${registry.url}\ncache=${join(cacheRoot, 'cache')}\n`);
	const manifestText = `${JSON.stringify({
		private: true,
		packageManager: 'npm@12.2.3',
		scripts: {verify: 'node -e ""'},
		dependencies: {[packageName]: '^1.0.0'},
	})}\n`;
	await writeFile(join(repoRoot, 'package.json'), manifestText);
	await exec('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], {
		cwd: repoRoot,
		env: {...process.env},
	});
	const remoteRoot = await temporary(context);
	await exec('git', ['init', '--bare', remoteRoot]);
	await exec('git', ['init', '-b', 'main'], {cwd: repoRoot});
	await exec('git', ['config', 'user.name', 'Fixture'], {cwd: repoRoot});
	await exec('git', ['config', 'user.email', 'fixture@example.com'], {cwd: repoRoot});
	await exec('git', ['add', '.'], {cwd: repoRoot});
	await exec('git', ['commit', '-m', 'fixture'], {cwd: repoRoot});
	await exec('git', ['remote', 'add', 'origin', remoteRoot], {cwd: repoRoot});
	await exec('git', ['push', '-u', 'origin', 'main'], {cwd: repoRoot});
	registry.publish();

	const fleetRoot = await temporary(context);
	await writeFile(
		join(fleetRoot, 'dependency-maintainer.fleet.json'),
		JSON.stringify({
			owner: 'serve-owner',
			concurrency: 1,
			discoveryRoots: [],
			localPaths: {[packageName]: repoRoot},
		}),
	);
	const api = await githubServer(context, packageName);
	const tty = await temporary(context);
	const preload = join(tty, 'tty.mjs');
	await writeFile(preload, 'process.stdout.isTTY = true;\nprocess.stderr.isTTY = true;\n');
	const bin = join(tty, 'bin');
	await mkdir(bin);
	const openedPath = join(tty, 'opened');
	const launcher = join(bin, process.platform === 'darwin' ? 'open' : 'xdg-open');
	await writeFile(launcher, `#!/bin/sh\nprintf '%s' "$1" > "${openedPath}"\n`, {mode: 0o700});
	const child = spawn(process.execPath, [cli, 'fleet', 'serve', '--root', fleetRoot, '--port', '0', '--open'], {
		cwd: fleetRoot,
		env: {
			...process.env,
			PATH: `${bin}:${process.env['PATH'] ?? ''}`,
			GITHUB_TOKEN: 'test-token',
			GITHUB_API_URL: api,
			CI: '',
			TERM: 'xterm-256color',
			NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
		},
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	context.onTestFinished(() => {
		if (child.exitCode === null) {
			child.kill('SIGKILL');
		}
	});
	let stdout = '';
	let stderr = '';
	const url = await new Promise<string>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`Server did not print a URL.\n${stderr}`)), 20_000);
		child.stdout.setEncoding('utf8');
		child.stderr.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => {
			stdout += chunk;
			const match = /Interactive dashboard: (http:\/\/127\.0\.0\.1:\d+)/u.exec(stdout);
			if (match?.[1] !== undefined) {
				clearTimeout(timer);
				resolve(match[1]);
			}
		});
		child.stderr.on('data', (chunk: string) => {
			stderr += chunk;
		});
		child.once('exit', (code, signal) => {
			clearTimeout(timer);
			reject(new Error(`Server exited early (${code ?? signal}).\n${stderr}`));
		});
	});
	const opened = await waitFor(async () => {
		try {
			return await readFile(openedPath, 'utf8');
		} catch {
			return null;
		}
	});
	assert.equal(opened, url);

	const page = await fetch(url);
	const html = await page.text();
	const token = /<meta name="dashboard-token" content="([^"]+)">/u.exec(html)?.[1];
	assert(token);
	const headers: Record<string, string> = {'x-dashboard-token': token, origin: url, 'content-type': 'application/json'};
	const getState = async (): Promise<State> => stateSchema.parse(parseJson(await (await fetch(`${url}/api/state`, {headers})).text()));
	const post = async (path: string, body: unknown, method = 'POST'): Promise<{status: number; body: unknown}> => {
		const response = await fetch(`${url}${path}`, {method, headers, body: JSON.stringify(body)});
		return {status: response.status, body: parseJson(await response.text())};
	};

	const initial = await waitFor(async () => {
		const current = await getState();
		const repo = current.repositories.find(({name}) => name === packageName);
		const active = current.jobs.some((job) => job.status === 'queued' || job.status === 'running');
		return !active && repo?.report ? current : null;
	});
	const repository = initial.repositories.find(({name}) => name === packageName);
	assert.equal(initial.owner, 'serve-owner');
	assert.equal(repository?.writable, true);
	assert.equal(repository?.git?.ready, true);
	assert.equal(repository?.git?.branch, 'main');
	assert.equal(repository?.git?.upstream, 'origin/main');
	assert.equal(repository?.report?.problems.length, 0);
	const finding = repository?.report?.findings.find(({package: dependency}) => dependency === packageName);
	assert.deepEqual(
		{current: finding?.current, target: finding?.target, status: finding?.status},
		{current: '1.0.0', target: '2.0.0', status: 'update'},
	);
	assert(finding);

	const deferred = await post('/api/defer', {
		repository: packageName,
		package: packageName,
		project: '.',
		to: '*',
		reason: 'Wait for a manual check.',
	});
	assert.equal(deferred.status, 202, JSON.stringify(deferred.body));
	const deferredState = await waitFor(async () => {
		const current = await getState();
		const active = current.jobs.some((job) => job.status === 'queued' || job.status === 'running');
		const dependency = current.repositories
			.find(({name}) => name === packageName)
			?.report?.findings.find(({package: item}) => item === packageName);
		return !active && dependency?.status === 'deferred' ? current : null;
	});
	assert.equal(deferredState.repositories.find(({name}) => name === packageName)?.deferRules[0]?.reason, 'Wait for a manual check.');
	const storedConfig = JSON.parse(await readFile(join(fleetRoot, 'dependency-maintainer.fleet.json'), 'utf8')) as {
		localPaths: Record<string, string>;
		repositories: {scanOverrides: Record<string, {defer: {package: string}[]}>};
	};
	assert.equal(storedConfig.localPaths[packageName], repoRoot);
	assert.equal(storedConfig.repositories.scanOverrides[packageName]?.defer[0]?.package, packageName);

	const removed = await post('/api/defer', {repository: packageName, index: 0}, 'DELETE');
	assert.equal(removed.status, 202, JSON.stringify(removed.body));
	const restored = await waitFor(async () => {
		const current = await getState();
		const active = current.jobs.some((job) => job.status === 'queued' || job.status === 'running');
		const dependency = current.repositories
			.find(({name}) => name === packageName)
			?.report?.findings.find(({package: item}) => item === packageName);
		return !active && dependency?.status === 'update' ? current : null;
	});
	const restoredFinding = restored.repositories
		.find(({name}) => name === packageName)
		?.report?.findings.find(({package: item}) => item === packageName);
	assert(restoredFinding);

	const updateResponse = await post('/api/update', {
		selection: [{repository: packageName, id: restoredFinding.id, target: restoredFinding.target}],
	});
	assert.equal(updateResponse.status, 202, JSON.stringify(updateResponse.body));
	const updateJob = z.object({job: z.object({id: z.string()})}).parse(updateResponse.body).job;
	const updated = await waitFor(async () => {
		const current = await getState();
		const job = current.jobs.find((item) => item.id === updateJob.id);
		return job && job.status !== 'queued' && job.status !== 'running' ? current : null;
	});
	const finished = updated.jobs.find((job) => job.id === updateJob.id);
	assert.equal(finished?.status, 'succeeded', JSON.stringify(finished));
	assert.equal(finished?.result?.updated, 1);
	assert.deepEqual(finished?.result?.changedFiles, [
		{repository: packageName, path: 'package.json'},
		{repository: packageName, path: 'package-lock.json'},
	]);
	const updatedRepository = updated.repositories.find(({name}) => name === packageName);
	const remaining = updatedRepository?.report?.findings ?? [];
	assert.deepEqual(remaining, []);
	assert.match(await readFile(join(repoRoot, 'package.json'), 'utf8'), /"\^2\.0\.0"/);
	assert.match(await readFile(join(repoRoot, 'package-lock.json'), 'utf8'), /"version": "2\.0\.0"/);
	assert.equal((await exec('git', ['log', '-1', '--format=%s'], {cwd: repoRoot})).stdout.trim(), 'chore(deps): update dependencies');
	assert.equal(
		(await exec('git', ['rev-parse', 'HEAD'], {cwd: repoRoot})).stdout.trim(),
		(await exec('git', ['--git-dir', remoteRoot, 'rev-parse', 'main'])).stdout.trim(),
	);
	assert.equal((await exec('git', ['status', '--porcelain', '--untracked-files=no'], {cwd: repoRoot})).stdout.trim(), '');

	const changesResponse = await fetch(`${url}/api/repositories/${encodeURIComponent(packageName)}/changes`, {headers});
	assert.equal(changesResponse.status, 200);
	const changes = z
		.object({repository: z.string(), files: z.array(z.string()), diff: z.string()})
		.parse(parseJson(await changesResponse.text()));
	assert.equal(changes.repository, packageName);
	assert.deepEqual(changes.files, []);
	assert.equal(changes.diff, '');

	child.kill('SIGTERM');
	const exit = await new Promise<{code: number | null; signal: NodeJS.Signals | null}>((resolve) => {
		child.once('exit', (code, signal) => resolve({code, signal}));
	});
	assert.equal(exit.code, 143, stderr);
});

test('fleet serve validates options before authentication or network requests', async (context) => {
	const root = await temporary(context);
	const run = async (...args: string[]): Promise<{stdout: string; stderr: string; code: number}> => {
		try {
			return {
				...(await exec(process.execPath, [cli, 'fleet', 'serve', '--root', root, ...args], {
					cwd: root,
					timeout: 10_000,
					env: {...process.env, GITHUB_TOKEN: '', PATH: root},
				})),
				code: 0,
			};
		} catch (error) {
			return z.object({stdout: z.string(), stderr: z.string(), code: z.number()}).parse(error);
		}
	};
	const badPort = await run('--port', '70000');
	assert.equal(badPort.code, 1);
	assert.match(badPort.stderr, /Invalid --port: 70000/);
	const badPortText = await run('--port', 'abc');
	assert.equal(badPortText.code, 1);
	assert.match(badPortText.stderr, /Invalid --port: abc/);
	const invalidFlags = await run('--json');
	assert.equal(invalidFlags.code, 1);
	assert.match(invalidFlags.stderr, /Usage: dependency-maintainer/);
	const nonFleet = await exec(process.execPath, [cli, 'check', '--root', root, '--port', '0'], {
		timeout: 10_000,
		env: {...process.env, GITHUB_TOKEN: '', PATH: root},
	}).then(
		() => ({code: 0, stderr: ''}),
		(error: unknown) => z.object({code: z.number(), stderr: z.string()}).parse(error),
	);
	assert.equal(nonFleet.code, 1);
	assert.match(nonFleet.stderr, /Usage: dependency-maintainer/);
});
