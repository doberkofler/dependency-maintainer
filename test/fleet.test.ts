import {strict as assert} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdir, readdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {createServer, type Server as HttpServer} from 'node:http';
import {createServer as createNetServer} from 'node:net';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

import {test, type TestContext} from 'vitest';
import {z} from 'zod';

import {temporary} from './temporary.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const packageName = 'fleet-fixture';
const fleetReport = z.object({
	version: z.literal(1),
	generatedAt: z.string(),
	owner: z.string(),
	repositories: z.array(
		z.object({
			name: z.string(),
			status: z.string(),
			localPath: z.string().nullable().optional(),
			localKind: z.string().optional(),
			reason: z.string().nullable().optional(),
			checks: z.string(),
			latestRelease: z
				.object({
					tag: z.string(),
					url: z.string(),
					publishedAt: z.string().nullable(),
					commitsSince: z.number().nullable(),
					compareUrl: z.string().nullable(),
				})
				.nullable(),
			totals: z.object({outdated: z.number(), eligible: z.number()}),
			projects: z.array(
				z.object({
					path: z.string(),
					manager: z.string().nullable(),
					workspace: z.string().nullable(),
					lockfile: z.string().nullable(),
					verify: z.array(z.string()).nullable(),
					status: z.string(),
				}),
			),
			findings: z.array(z.object({package: z.string(), current: z.string(), latest: z.string(), target: z.string().optional()})),
			problems: z.array(z.unknown()),
		}),
	),
});

async function run(root: string, env: Record<string, string>, ...args: string[]): Promise<{stdout: string; stderr: string; code: number}> {
	try {
		return {
			...(await exec(process.execPath, [cli, ...args], {cwd: root, timeout: 60_000, env: {...process.env, ...env}})),
			code: 0,
		};
	} catch (error) {
		return z.object({stdout: z.string(), stderr: z.string(), code: z.number()}).parse(error);
	}
}

async function terminalEnv(root: string): Promise<Record<string, string>> {
	const preload = join(root, 'tty.mjs');
	await writeFile(preload, 'process.stdout.isTTY = true;\nprocess.stderr.isTTY = true;\n');
	return {CI: '', TERM: 'xterm-256color', NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`};
}

async function listen(server: HttpServer): Promise<string> {
	server.listen(0, '127.0.0.1');
	await new Promise<void>((ready, reject) => {
		server.once('listening', ready);
		server.once('error', reject);
	});
	const address = server.address();
	assert(address && typeof address !== 'string');
	return `http://127.0.0.1:${address.port}`;
}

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

async function registryServer(context: TestContext): Promise<{url: string; publish: () => void}> {
	const versions = ['1.0.0', '1.1.0', '2.0.0'];
	let available = versions.slice(0, 1);
	const server = createServer((request, response) => {
		if (request.url === `/${packageName}`) {
			const metadata = {
				name: packageName,
				'dist-tags': {latest: available.at(-1)},
				versions: Object.fromEntries(available.map((version) => [version, {name: packageName, version}])),
			};
			response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(metadata));
		} else {
			response.writeHead(404).end();
		}
	});
	const url = await listen(server);
	context.onTestFinished(() => close(server));
	return {
		url,
		publish: () => {
			available = versions;
		},
	};
}

async function sourceCheckout(context: TestContext, registry: string, brokenManifest: boolean): Promise<string> {
	const root = await temporary(context);
	await writeFile(
		join(root, 'package.json'),
		JSON.stringify({private: true, packageManager: 'npm@12.2.3', dependencies: {[packageName]: '^1.0.0'}}),
	);
	await writeFile(join(root, '.npmrc'), `registry=${registry}\ncache=${join(root, '.cache')}\n`);
	await writeFile(join(root, '.gitignore'), '.cache/\n');
	if (brokenManifest) {
		await mkdir(join(root, 'test', 'fixtures', 'broken'), {recursive: true});
		await writeFile(join(root, 'test', 'fixtures', 'broken', 'package.json'), '{"private":true}');
	}
	await exec('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], {cwd: root, env: {...process.env}});
	await exec('git', ['init', '-b', 'main'], {cwd: root});
	await exec('git', ['add', '.'], {cwd: root});
	await exec('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'fixture'], {cwd: root});
	return root;
}

async function githubServer(context: TestContext, cloneUrl: string): Promise<string> {
	const repositories = [
		{
			name: 'archived-repo',
			full_name: 'fleet-owner/archived-repo',
			private: false,
			archived: true,
			disabled: false,
			fork: false,
			default_branch: 'main',
			pushed_at: '2026-01-01T00:00:00Z',
			html_url: 'https://github.example/fleet-owner/archived-repo',
			clone_url: cloneUrl,
		},
		{
			name: 'private-repo',
			full_name: 'fleet-owner/private-repo',
			private: true,
			archived: false,
			disabled: false,
			fork: false,
			default_branch: 'main',
			pushed_at: '2026-02-01T00:00:00Z',
			html_url: 'https://github.example/fleet-owner/private-repo',
			clone_url: cloneUrl,
		},
		{
			name: 'sample-repo',
			full_name: 'fleet-owner/sample-repo',
			private: false,
			archived: false,
			disabled: false,
			fork: false,
			default_branch: 'main',
			pushed_at: '2026-03-01T00:00:00Z',
			html_url: 'https://github.example/fleet-owner/sample-repo',
			clone_url: cloneUrl,
		},
	];
	const server = createServer((request, response) => {
		const path = (request.url ?? '').split('?')[0];
		if (request.headers.authorization !== 'Bearer test-token') {
			response.writeHead(401).end();
		} else if (path === '/user') {
			response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({login: 'fleet-owner'}));
		} else if (path === '/users/other-org') {
			response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({type: 'Organization'}));
		} else if (path === '/orgs/other-org/repos') {
			response.writeHead(200, {'content-type': 'application/json'}).end('[]');
		} else if (path === '/users/fleet-owner') {
			response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({type: 'User'}));
		} else if (path === '/user/repos') {
			response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(repositories));
		} else if (path === '/repos/fleet-owner/sample-repo/releases/latest') {
			response
				.writeHead(200, {'content-type': 'application/json'})
				.end(JSON.stringify({tag_name: 'v1.2.3', html_url: 'https://github.example/release', published_at: '2026-02-15T00:00:00Z'}));
		} else if (path === '/repos/fleet-owner/sample-repo/compare/v1.2.3...main') {
			response
				.writeHead(200, {'content-type': 'application/json'})
				.end(JSON.stringify({ahead_by: 3, html_url: 'https://github.example/compare/v1.2.3...main'}));
		} else if (path === '/repos/fleet-owner/sample-repo/commits/main/check-runs') {
			response
				.writeHead(200, {'content-type': 'application/json'})
				.end(JSON.stringify({check_runs: [{status: 'completed', conclusion: 'success'}]}));
		} else if (path === '/repos/fleet-owner/sample-repo/deployments') {
			response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify([]));
		} else {
			response.writeHead(404).end();
		}
	});
	const url = await listen(server);
	context.onTestFinished(() => close(server));
	return url;
}

type Mailbox = {readonly port: number; readonly messages: string[]; readonly server: Closable};

async function smtpServer(): Promise<Mailbox> {
	const messages: string[] = [];
	const server = createNetServer((socket) => {
		socket.write('220 localhost ESMTP dependency-maintainer\r\n');
		let buffer = '';
		let dataMode = false;
		socket.on('data', (chunk: Buffer) => {
			buffer += chunk.toString('utf8');
			for (;;) {
				if (dataMode) {
					const end = buffer.indexOf('\r\n.\r\n');
					if (end === -1) {
						return;
					}
					messages.push(buffer.slice(0, end));
					buffer = buffer.slice(end + 5);
					dataMode = false;
					socket.write('250 2.0.0 queued\r\n');
					continue;
				}
				const end = buffer.indexOf('\r\n');
				if (end === -1) {
					return;
				}
				const line = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				const command = line.toUpperCase();
				if (command.startsWith('EHLO')) {
					socket.write('250-localhost\r\n250 SIZE 10485760\r\n');
				} else if (command.startsWith('DATA')) {
					dataMode = true;
					socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
				} else if (command.startsWith('QUIT')) {
					socket.write('221 Bye\r\n');
					socket.end();
				} else {
					socket.write('250 OK\r\n');
				}
			}
		});
	});
	server.listen(0, '127.0.0.1');
	await new Promise<void>((ready, reject) => {
		server.once('listening', ready);
		server.once('error', reject);
	});
	const address = server.address();
	assert(address && typeof address !== 'string');
	return {port: address.port, messages, server};
}

type FleetOptions = {
	readonly withConfig?: boolean;
	readonly mail?: {readonly port: number};
	readonly brokenManifest?: boolean;
	readonly scanOverrides?: Readonly<Record<string, {readonly exclude: readonly string[]}>>;
	readonly skip?: Readonly<Record<string, {readonly reason: string}>>;
	readonly trustRepositoryConfig?: boolean;
	readonly localPaths?: Readonly<Record<string, string>>;
	readonly discoveryRoots?: readonly string[];
	readonly verify?: readonly string[];
};

async function fleetFixture(
	context: TestContext,
	options: FleetOptions = {},
): Promise<{root: string; env: Record<string, string>; source: string}> {
	const root = await temporary(context);
	const home = join(root, 'home');
	await mkdir(home);
	const registry = await registryServer(context);
	const source = await sourceCheckout(context, registry.url, options.brokenManifest ?? false);
	registry.publish();
	const api = await githubServer(context, `file://${source}`);
	const config = {
		owner: 'fleet-owner',
		concurrency: 1,
		checkout: join(root, 'checkouts'),
		discoveryRoots: options.discoveryRoots ?? [],
		...(options.localPaths === undefined ? {} : {localPaths: options.localPaths}),
		scan: options.verify === undefined ? {} : {verify: options.verify},
		...(options.scanOverrides === undefined && options.skip === undefined && options.trustRepositoryConfig === undefined
			? {}
			: {
					repositories: {
						...(options.skip === undefined ? {} : {skip: options.skip}),
						...(options.scanOverrides === undefined ? {} : {scanOverrides: options.scanOverrides}),
						...(options.trustRepositoryConfig === undefined ? {} : {trustRepositoryConfig: options.trustRepositoryConfig}),
					},
				}),
		...(options.mail === undefined
			? {}
			: {
					mail: {
						to: ['dev@example.com'],
						from: 'fleet@example.com',
					},
				}),
	};
	if (options.withConfig !== false) {
		await writeFile(join(root, 'dependency-maintainer.fleet.json'), JSON.stringify(config));
		await mkdir(join(root, 'checkouts'), {recursive: true});
	}
	return {
		root,
		source,
		env: {
			HOME: home,
			GITHUB_TOKEN: 'test-token',
			GITHUB_API_URL: api,
			...(options.mail === undefined ? {} : {SMTP_HOST: '127.0.0.1', SMTP_PORT: String(options.mail.port), SMTP_SECURE: 'false'}),
		},
	};
}

test('fleet check writes report.html in the working directory and preserves it when output is suppressed', async (context) => {
	const cwd = await temporary(context);
	const root = await temporary(context);
	const env = {GITHUB_API_URL: await githubServer(context, 'unused'), GITHUB_TOKEN: 'test-token'};
	const path = join(cwd, 'report.html');
	await writeFile(join(root, 'dependency-maintainer.fleet.json'), '{"owner":"other-org"}');
	await writeFile(path, 'old report');
	const checked = await run(cwd, env, 'fleet', 'check', '--root', root);
	assert.equal(checked.code, 0, checked.stderr);
	assert.match(checked.stderr, /HTML report: .*report\.html/);
	assert.match(await readFile(path, 'utf8'), /Dependency maintenance dashboard/);
	await assert.rejects(readFile(join(root, 'report.html')), {code: 'ENOENT'});

	await writeFile(path, 'keep this report');
	const noHtml = await run(cwd, env, 'fleet', 'check', '--root', root, '--no-html');
	assert.equal(noHtml.code, 0, noHtml.stderr);
	assert.match(noHtml.stdout, /Scan completed in .*Total repositories/s);
	assert.doesNotMatch(noHtml.stdout, /other-org/);
	assert.doesNotMatch(noHtml.stderr, /HTML report:/);
	assert.equal(await readFile(path, 'utf8'), 'keep this report');
	const json = await run(cwd, env, 'fleet', 'check', '--root', root, '--json');
	assert.equal(json.code, 0, json.stderr);
	assert.match(json.stdout, /other-org/);
	assert.doesNotMatch(json.stderr, /HTML report:|Scan completed/);
	assert.equal(await readFile(path, 'utf8'), 'keep this report');
});

test('--no-html is exclusive to fleet check and conflicts with --html', async (context) => {
	const root = await temporary(context);
	for (const args of [['fleet', 'check', '--html', 'digest.html'], ['fleet', 'inventory'], ['check']]) {
		const result = await run(root, {GITHUB_TOKEN: '', PATH: root}, ...args, '--no-html');
		assert.equal(result.code, 1);
		assert.match(result.stderr, /Use --no-html only with fleet check and without --html/);
	}
});

test('--open launches the saved report as one argument only on an interactive terminal', async (context) => {
	const root = await temporary(context);
	const env = {PATH: root, GITHUB_API_URL: await githubServer(context, 'unused'), GITHUB_TOKEN: 'test-token', CI: ''};
	const tty = {...env, ...(await terminalEnv(root))};
	const launcher = join(root, process.platform === 'darwin' ? 'open' : 'xdg-open');
	await writeFile(launcher, '#!/bin/sh\n[ "$#" = 1 ] && [ -f "$1" ] && echo "$1" > opened\n', {mode: 0o700});
	const args = ['fleet', 'check', '--owner', 'other-org', '--open'];
	for (const source of [env, {...tty, CI: 'true'}]) {
		const skipped = await run(root, source, ...args);
		assert.equal(skipped.code, 0, skipped.stderr);
		await assert.rejects(readFile(join(root, 'opened')), {code: 'ENOENT'});
	}
	for (const path of ['report.html', 'custom report #1.html']) {
		const checked = await run(root, tty, ...args, ...(path === 'report.html' ? [] : ['--html', path]));
		assert.equal(checked.code, 0, checked.stderr);
		assert.equal((await readFile(join(root, 'opened'), 'utf8')).trim(), join(root, path));
	}
	await rm(launcher);
	const failed = await run(root, tty, ...args);
	assert.equal(failed.code, 0, failed.stderr);
	assert.match(failed.stderr, /could not open the saved report/);
	assert.match(await readFile(join(root, 'report.html'), 'utf8'), /Dependency maintenance dashboard/);
});

test('--open requires a local report before scanning', async (context) => {
	const root = await temporary(context);
	for (const args of [['fleet', 'check', '--no-html'], ['fleet', 'check', '--json'], ['fleet', 'inventory'], ['check']]) {
		const result = await run(root, {GITHUB_TOKEN: '', PATH: root}, ...args, '--open');
		assert.equal(result.code, 1);
		assert.match(result.stderr, /--open requires a local HTML report/);
	}
});

test('report links encode the file URL and keep the readable path in plain logs', async (context) => {
	const root = await temporary(context);
	const env = {GITHUB_API_URL: await githubServer(context, 'unused'), GITHUB_TOKEN: 'test-token', CI: ''};
	const tty = {...env, ...(await terminalEnv(root))};
	const path = join(root, 'a report #1%.html');
	const args = ['fleet', 'check', '--owner', 'other-org', '--json', '--html', path];
	const linked = await run(root, tty, ...args);
	assert.equal(linked.code, 0, linked.stderr);
	assert.equal(fleetReport.parse(JSON.parse(linked.stdout)).owner, 'other-org');
	assert.ok(linked.stderr.includes(`HTML report: \x1b]8;;${pathToFileURL(path).href}\x1b\\${path}\x1b]8;;\x1b\\`));
	for (const source of [env, {...tty, CI: 'true'}, {...tty, TERM: 'dumb'}]) {
		const result = await run(root, source, ...args);
		assert.equal(result.code, 0, result.stderr);
		assert.ok(result.stderr.includes(`HTML report: ${path}`));
		assert.ok(!result.stderr.includes('\x1b'));
	}
});

test('interactive fleet checks show live stages without changing JSON or listing repositories', async (context) => {
	const {root, env} = await fleetFixture(context, {withConfig: false});
	const checked = await run(root, {...env, ...(await terminalEnv(root))}, 'fleet', 'check', '--json');
	assert.equal(checked.code, 0, checked.stderr);
	assert.equal(fleetReport.parse(JSON.parse(checked.stdout)).repositories.length, 3);
	assert.doesNotMatch(checked.stderr, /Authenticating|Discovering|Found 3 repositories/);
	assert.match(checked.stderr, /0\/2.*private-repo.*Refreshing checkout/s);
	assert.match(checked.stderr, /sample-repo.*Checking dependencies/s);
	assert.match(checked.stderr, /2\/2.*100%/);
	assert.doesNotMatch(checked.stderr, /archived-repo|test-token|Scan completed/);
});

test('fleet check prints only grouped errors and aligned totals while keeping full details in HTML', async (context) => {
	const {root, env} = await fleetFixture(context, {brokenManifest: true, scanOverrides: {'sample-repo': {exclude: ['test/fixtures']}}});
	const checked = await run(root, {...env, ...(await terminalEnv(root))}, 'fleet', 'check');
	assert.equal(checked.code, 2, checked.stderr || checked.stdout);
	assert.match(checked.stdout, /Scan incomplete after .*Errors \(1 repository\).*1  No npm or pnpm manager evidence.*Summary/s);
	assert.match(checked.stdout, /Total repositories\s+3/);
	assert.match(checked.stdout, /Scan errors\s+1/);
	assert.match(checked.stdout, /Outdated dependencies\s+2/);
	assert.match(checked.stdout, /Eligible updates\s+2/);
	assert.doesNotMatch(checked.stdout, /private-repo|sample-repo|archived-repo|test\/fixtures/);
	const html = await readFile(join(root, 'report.html'), 'utf8');
	assert.match(html, /private-repo/);
	assert.match(html, /test\/fixtures\/broken/);
	assert.match(html, /No npm or pnpm manager evidence/);
	const detailed = await run(root, env, 'fleet', 'check', '--no-html');
	assert.equal(detailed.code, 2, detailed.stderr || detailed.stdout);
	assert.match(detailed.stdout, /Errors \(1 repository\)\s+private-repo\s+test\/fixtures\/broken: No npm or pnpm manager evidence\./s);
	assert.match(detailed.stdout, /Summary/);
});

test('fleet progress stays out of CI and redirected output', async (context) => {
	const root = await temporary(context);
	const env = {GITHUB_API_URL: await githubServer(context, 'unused'), GITHUB_TOKEN: 'test-token', CI: ''};
	for (const source of [env, {...env, ...(await terminalEnv(root)), CI: 'true'}]) {
		const result = await run(root, source, 'fleet', 'check', '--owner', 'other-org', '--no-html');
		assert.equal(result.code, 0, result.stderr);
		assert.equal(result.stderr, '');
		assert.match(result.stdout, /Scan completed in .*Total repositories\s+0/s);
		assert.doesNotMatch(result.stdout, /other-org/);
	}
});

test('fleet check defaults to the authenticated owner and renders a digest without a config file', async (context) => {
	const {root, env} = await fleetFixture(context, {withConfig: false});
	const htmlPath = join(root, 'reports', 'digest.html');
	const checked = await run(root, env, 'fleet', 'check', '--json', '--html', htmlPath);
	assert.equal(checked.code, 0, checked.stderr || checked.stdout);
	await assert.rejects(readFile(join(root, 'report.html')), {code: 'ENOENT'});
	const report = fleetReport.parse(JSON.parse(checked.stdout));
	assert.equal(report.owner, 'fleet-owner');
	assert.deepEqual(
		report.repositories.map(({name, status}) => ({name, status})),
		[
			{name: 'archived-repo', status: 'skipped'},
			{name: 'private-repo', status: 'updates'},
			{name: 'sample-repo', status: 'updates'},
		],
	);
	const sample = report.repositories.find(({name}) => name === 'sample-repo');
	assert(sample);
	assert.equal(sample.checks, 'success');
	assert.equal(sample.latestRelease?.tag, 'v1.2.3');
	assert.equal(sample.latestRelease?.commitsSince, 3);
	assert.deepEqual(
		sample.findings.map(({package: dependency, current, latest, target}) => ({dependency, current, latest, target})),
		[{dependency: packageName, current: '1.0.0', latest: '2.0.0', target: '2.0.0'}],
	);
	assert.equal(sample.totals.outdated, 1);
	assert.equal(sample.totals.eligible, 1);
	const html = await readFile(htmlPath, 'utf8');
	assert.match(html, /Dependency maintenance dashboard/);
	assert.match(html, /sample-repo/);
	assert.match(html, /Updates available/);
	assert.match(html, new RegExp(packageName));
	assert.match(html, /Copy AI prompt/);
	const embedded = html.match(/<script type="application\/json" id="dashboard-data">([\s\S]*?)<\/script>/)?.[1];
	assert(embedded);
	const dashboardState = z
		.object({
			capabilities: z.object({applyUpdates: z.boolean(), copyPromptAndCommands: z.boolean()}),
			state: z.object({
				repositories: z.array(
					z.object({
						name: z.string(),
						url: z.string(),
						report: z.object({
							findings: z.array(z.object({package: z.string(), section: z.string(), project: z.string()})),
						}),
					}),
				),
			}),
		})
		.parse(JSON.parse(embedded));
	assert.equal(dashboardState.capabilities.applyUpdates, false);
	assert.equal(dashboardState.capabilities.copyPromptAndCommands, true);
	assert.deepEqual(
		dashboardState.state.repositories.map(({name}) => name),
		['archived-repo', 'private-repo', 'sample-repo'],
	);
	const sampleHtml = dashboardState.state.repositories.find(({name}) => name === 'sample-repo');
	assert(sampleHtml);
	assert.equal(sampleHtml.url, 'https://github.example/fleet-owner/sample-repo');
	assert.equal(sampleHtml.report.findings[0]?.package, packageName);
	assert.equal(sampleHtml.report.findings[0]?.project, '.');
	assert.equal(sampleHtml.report.findings[0]?.section, 'dependencies');
});

test('fleet report maps local working copies and verification for dashboard commands', async (context) => {
	const {root, env} = await fleetFixture(context, {
		localPaths: {'sample-repo': 'local/sample-repo'},
		verify: ['npm', 'run', 'verify'],
	});
	const htmlPath = join(root, 'reports', 'dashboard.html');
	const checked = await run(root, env, 'fleet', 'check', '--json', '--html', htmlPath);
	assert.equal(checked.code, 0, checked.stderr || checked.stdout);
	const report = z
		.object({
			repositories: z.array(
				z.object({
					name: z.string(),
					localPath: z.string().nullable(),
					projects: z.array(z.object({path: z.string(), verify: z.array(z.string()).nullable()})),
				}),
			),
		})
		.parse(JSON.parse(checked.stdout));
	const sample = report.repositories.find(({name}) => name === 'sample-repo');
	assert(sample);
	assert.equal(sample.localPath, join(root, 'local/sample-repo'));
	assert.deepEqual(sample.projects, [{path: '.', verify: ['npm', 'run', 'verify']}]);
	const html = await readFile(htmlPath, 'utf8');
	const embedded = html.match(/<script type="application\/json" id="dashboard-data">([\s\S]*?)<\/script>/)?.[1];
	assert(embedded);
	const dashboardState = z
		.object({
			state: z.object({
				repositories: z.array(
					z.object({
						name: z.string(),
						localPath: z.string().nullable(),
						report: z.object({
							projects: z.array(z.object({path: z.string(), verify: z.array(z.string()).nullable()})),
						}),
					}),
				),
			}),
		})
		.parse(JSON.parse(embedded));
	const sampleDashboard = dashboardState.state.repositories.find(({name}) => name === 'sample-repo');
	assert(sampleDashboard);
	assert.equal(sampleDashboard.localPath, join(root, 'local/sample-repo'));
	assert.deepEqual(sampleDashboard.report.projects, [{path: '.', verify: ['npm', 'run', 'verify']}]);
});

test('fleet check discovers nested local checkouts under the home discovery root', async (context) => {
	const {root, env, source} = await fleetFixture(context, {discoveryRoots: ['~']});
	const nested = join(root, 'home', 'private', 'renamed-checkout');
	await mkdir(nested, {recursive: true});
	await exec('git', ['init', '-b', 'main', nested]);
	await exec('git', ['remote', 'add', 'origin', `file://${source}`], {cwd: nested});
	const checked = await run(root, env, 'fleet', 'check', '--json');
	assert.equal(checked.code, 0, checked.stderr || checked.stdout);
	const report = fleetReport.parse(JSON.parse(checked.stdout));
	const sample = report.repositories.find(({name}) => name === 'sample-repo');
	assert.equal(sample?.localKind, 'discovered');
	assert.equal(sample?.localPath, nested);
});

test('fleet check removes temporary and legacy checkout directories after scanning', async (context) => {
	const {root, env} = await fleetFixture(context);
	const cached = join(root, 'checkouts', 'sample-repo');
	await exec('git', ['init', '-b', 'main', cached]);
	await exec('git', ['remote', 'add', 'origin', join(root, 'previous-owner')], {cwd: cached});
	const checked = await run(root, env, 'fleet', 'check', '--json');
	assert.equal(checked.code, 0, checked.stderr || checked.stdout);
	const report = fleetReport.parse(JSON.parse(checked.stdout));
	assert.equal(report.repositories.find(({name}) => name === 'sample-repo')?.status, 'updates');
	assert.deepEqual(await readdir(join(root, 'checkouts')), []);
});

test('fleet check reports duplicate discovered local working copies as attention required', async (context) => {
	const {root, env, source} = await fleetFixture(context, {discoveryRoots: ['~']});
	for (const name of ['first-checkout', 'second-checkout']) {
		const nested = join(root, 'home', name);
		await mkdir(nested, {recursive: true});
		await exec('git', ['init', '-b', 'main', nested]);
		await exec('git', ['remote', 'add', 'origin', `file://${source}`], {cwd: nested});
	}
	const checked = await run(root, env, 'fleet', 'check', '--json');
	assert.equal(checked.code, 2, checked.stderr || checked.stdout);
	const report = fleetReport.parse(JSON.parse(checked.stdout));
	const sample = report.repositories.find(({name}) => name === 'sample-repo');
	assert.equal(sample?.status, 'error');
	assert.match(sample?.reason ?? '', /Duplicate local working copies found: .*first-checkout.*second-checkout/);
});

test('fleet check removes stale clean managed copies and reports retained managed work beside a local checkout', async (context) => {
	const {root, env, source} = await fleetFixture(context, {discoveryRoots: ['~']});
	const local = join(root, 'home', 'local-sample');
	await exec('git', ['clone', '--branch', 'main', `file://${source}`, local]);
	const managed = join(root, '.dependency-maintainer', 'workspaces', 'fleet-owner', 'sample-repo');
	await mkdir(join(root, '.dependency-maintainer', 'workspaces', 'fleet-owner'), {recursive: true});
	await exec('git', ['clone', '--branch', 'main', `file://${source}`, managed]);

	const clean = await run(root, env, 'fleet', 'check', '--json');
	assert.equal(clean.code, 0, clean.stderr || clean.stdout);
	const cleanReport = fleetReport.parse(JSON.parse(clean.stdout));
	assert.equal(cleanReport.repositories.find(({name}) => name === 'sample-repo')?.status, 'updates');
	await assert.rejects(stat(managed), {code: 'ENOENT'});

	await exec('git', ['clone', '--branch', 'main', `file://${source}`, managed]);
	await writeFile(join(managed, 'uncommitted.txt'), 'keep me\n');
	const dirty = await run(root, env, 'fleet', 'check', '--json');
	assert.equal(dirty.code, 2, dirty.stderr || dirty.stdout);
	const dirtyReport = fleetReport.parse(JSON.parse(dirty.stdout));
	const sample = dirtyReport.repositories.find(({name}) => name === 'sample-repo');
	assert.equal(sample?.status, 'error');
	assert.match(sample?.reason ?? '', /Managed working copy retains uncommitted changes: .*local updates use .*local-sample/i);
	await stat(join(managed, 'uncommitted.txt'));
});

test('fleet inventory uses the GitHub CLI login when no token or config is supplied', async (context) => {
	const root = await temporary(context);
	const api = await githubServer(context, 'unused');
	await writeFile(join(root, 'gh'), '#!/bin/sh\n[ "$*" = "auth token --hostname github.com" ] || exit 1\necho test-token\n', {mode: 0o700});
	// Redirect only the test process's fetch calls so the production host check stays in place.
	const preload = join(root, 'redirect.mjs');
	await writeFile(
		preload,
		`const fetch = globalThis.fetch;
globalThis.fetch = (url, options) => fetch(${JSON.stringify(api)} + new URL(url).pathname, options);
`,
	);
	const env = {
		PATH: root,
		GITHUB_API_URL: 'https://api.github.com',
		GITHUB_TOKEN: '',
		NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
	};
	const listed = await run(root, env, 'fleet', 'inventory');
	assert.equal(listed.code, 0, listed.stderr);
	assert.match(listed.stdout, /3 repository\(ies\) for fleet-owner/);
	assert.doesNotMatch(listed.stdout + listed.stderr, /test-token/);
});

test('fleet reports login instructions without exposing gh output and protects custom API endpoints', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'gh'), '#!/bin/sh\necho sensitive-output >&2\nexit 1\n', {mode: 0o700});
	const env = {PATH: root, GITHUB_API_URL: 'https://api.github.com', GITHUB_TOKEN: ''};
	const failed = await run(root, env, 'fleet', 'inventory');
	assert.equal(failed.code, 1);
	assert.match(failed.stderr, /gh auth login.*GITHUB_TOKEN/);
	assert.doesNotMatch(failed.stderr + failed.stdout, /sensitive-output/);
	const custom = await run(root, {...env, GITHUB_API_URL: 'https://api.github.com.example.org'}, 'fleet', 'check');
	assert.equal(custom.code, 1);
	assert.match(custom.stderr, /GITHUB_TOKEN.*custom GITHUB_API_URL/);
});

test('fleet uses the explicit token and resolves owner from the CLI, configuration, then GitHub', async (context) => {
	const root = await temporary(context);
	const env = {PATH: root, GITHUB_API_URL: await githubServer(context, 'unused'), GITHUB_TOKEN: 'test-token'};
	const config = join(root, 'dependency-maintainer.fleet.json');
	await writeFile(config, '{"owner":"other-org"}');
	const configured = await run(root, env, 'fleet', 'inventory');
	assert.equal(configured.code, 0, configured.stderr);
	assert.match(configured.stdout, /0 repository\(ies\) for other-org/);
	const override = await run(root, env, 'fleet', 'inventory', '--owner', 'fleet-owner');
	assert.equal(override.code, 0, override.stderr);
	assert.match(override.stdout, /3 repository\(ies\) for fleet-owner/);
	await writeFile(config, '{}');
	const inferred = await run(root, env, 'fleet', 'inventory');
	assert.equal(inferred.code, 0, inferred.stderr);
	assert.match(inferred.stdout, /3 repository\(ies\) for fleet-owner/);
});

test('fleet rejects missing explicit files and invalid default configuration before authentication', async (context) => {
	const root = await temporary(context);
	const env = {PATH: root, GITHUB_TOKEN: ''};
	const missing = await run(root, env, 'fleet', 'check', '--config', join(root, 'missing.json'));
	assert.equal(missing.code, 1);
	assert.match(missing.stderr, /ENOENT.*missing\.json/);
	await writeFile(join(root, 'dependency-maintainer.fleet.json'), '{"owner":""}');
	const invalid = await run(root, env, 'fleet', 'inventory');
	assert.equal(invalid.code, 1);
	assert.match(invalid.stderr, /Invalid fleet configuration/);
});

test('fleet check emails the HTML digest over SMTP', async (context) => {
	const mailbox = await smtpServer();
	context.onTestFinished(() => close(mailbox.server));
	const {root, env} = await fleetFixture(context, {mail: {port: mailbox.port}});
	const checked = await run(root, env, 'fleet', 'check', '--mail');
	assert.equal(checked.code, 0, checked.stderr || checked.stdout);
	await assert.rejects(readFile(join(root, 'report.html')), {code: 'ENOENT'});
	assert.equal(mailbox.messages.length, 1);
	const message = mailbox.messages[0] ?? '';
	assert.match(message, /To: dev@example.com/);
	assert.match(message, /From: fleet@example.com/);
	assert.match(message, /Subject: Dependency maintenance digest/);
	assert.match(message, /sample-repo/);
	assert.match(message, /Dependency maintenance digest/);
});

test('fleet check treats deferred dependencies as up to date without demanding attention', async (context) => {
	const {root, env} = await fleetFixture(context);
	const htmlPath = join(root, 'reports', 'deferred.html');
	const checked = await run(root, env, 'fleet', 'check', '--json', '--html', htmlPath, '--defer', packageName);
	assert.equal(checked.code, 0, checked.stderr || checked.stdout);
	const report = fleetReport.parse(JSON.parse(checked.stdout));
	assert.deepEqual(
		report.repositories.map(({name, status}) => ({name, status})),
		[
			{name: 'archived-repo', status: 'skipped'},
			{name: 'private-repo', status: 'clean'},
			{name: 'sample-repo', status: 'clean'},
		],
	);
	const html = await readFile(htmlPath, 'utf8');
	const embedded = html.match(/<script type="application\/json" id="dashboard-data">([\s\S]*?)<\/script>/)?.[1];
	assert(embedded);
	const dashboardState = z
		.object({
			state: z.object({
				repositories: z.array(
					z.object({
						name: z.string(),
						report: z.object({
							status: z.string(),
							findings: z.array(z.object({status: z.string()})),
						}),
					}),
				),
			}),
		})
		.parse(JSON.parse(embedded));
	assert.deepEqual(
		dashboardState.state.repositories.map(({name, report: repositoryReport}) => ({name, status: repositoryReport.status})),
		[
			{name: 'archived-repo', status: 'skipped'},
			{name: 'private-repo', status: 'clean'},
			{name: 'sample-repo', status: 'clean'},
		],
	);
	assert.equal(
		dashboardState.state.repositories
			.flatMap(({report: repositoryReport}) => repositoryReport.findings)
			.filter(({status}) => status === 'deferred').length,
		2,
	);
	assert.doesNotMatch(html, /Postponed/);
	assert.match(html, /Deferred/);
});

test('fleet applies repository scan overrides and reports each problem once', async (context) => {
	const {root, env} = await fleetFixture(context, {
		brokenManifest: true,
		scanOverrides: {'sample-repo': {exclude: ['test/fixtures']}},
	});
	const checked = await run(root, {...env, ...(await terminalEnv(root)), NO_COLOR: '1'}, 'fleet', 'check', '--json');
	assert.equal(checked.code, 2, checked.stderr || checked.stdout);
	assert.ok(!checked.stderr.includes('\x1b[33m'));
	assert.ok(!checked.stderr.includes('\x1b[36m'));
	const report = fleetReport.parse(JSON.parse(checked.stdout));
	const sample = report.repositories.find(({name}) => name === 'sample-repo');
	const privateRepository = report.repositories.find(({name}) => name === 'private-repo');
	assert(sample);
	assert(privateRepository);
	assert.equal(sample.status, 'updates');
	assert.deepEqual(sample.problems, []);
	assert.equal(privateRepository.status, 'error');
	assert.deepEqual(
		privateRepository.projects.filter(({path}) => path === 'test/fixtures/broken'),
		[
			{
				path: 'test/fixtures/broken',
				manager: null,
				workspace: null,
				lockfile: null,
				verify: null,
				status: 'unsupported',
			},
		],
	);
	assert.deepEqual(privateRepository.problems, [
		{
			project: 'test/fixtures/broken',
			code: 'unsupported-manager',
			severity: 'error',
			message: 'No npm or pnpm manager evidence.',
			suggestion: 'Declare packageManager or a supported lockfile, or exclude an unrelated fixture or template directory.',
		},
	]);
});

test('fleet applies repository-local configuration and records setting origins', async (context) => {
	const {root, env, source} = await fleetFixture(context, {
		brokenManifest: true,
		verify: ['npm', 'run', 'verify'],
	});
	await writeFile(
		join(source, 'dependency-maintainer.config.json'),
		JSON.stringify({
			description: 'Repository with intentional test fixtures.',
			exclude: ['test/fixtures'],
			verify: ['node', '-e', 'process.exit(1)'],
		}),
	);
	await exec('git', ['add', 'dependency-maintainer.config.json'], {cwd: source});
	await exec('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'add repository config'], {
		cwd: source,
	});
	const checked = await run(root, env, 'fleet', 'check', '--json');
	assert.equal(checked.code, 0, checked.stderr || checked.stdout);
	const report = z
		.object({
			repositories: z.array(
				z.object({
					name: z.string(),
					status: z.string(),
					problems: z.array(z.unknown()),
					configuration: z.object({
						localConfig: z.string().nullable(),
						description: z.string().nullable(),
						verifyIgnored: z.boolean(),
						verify: z.object({command: z.array(z.string()).nullable(), origin: z.string()}),
						excludes: z.array(z.object({pattern: z.string(), origin: z.string()})),
					}),
				}),
			),
		})
		.parse(JSON.parse(checked.stdout));
	const sample = report.repositories.find(({name}) => name === 'sample-repo');
	const privateRepository = report.repositories.find(({name}) => name === 'private-repo');
	assert(sample);
	assert(privateRepository);
	for (const repository of [sample, privateRepository]) {
		assert.equal(repository.status, 'updates');
		assert.deepEqual(repository.problems, []);
		assert.equal(repository.configuration.localConfig, 'dependency-maintainer.config.json');
		assert.equal(repository.configuration.description, 'Repository with intentional test fixtures.');
		assert.equal(repository.configuration.verifyIgnored, true);
		assert.deepEqual(repository.configuration.verify, {command: ['npm', 'run', 'verify'], origin: 'global'});
		assert.deepEqual(repository.configuration.excludes, [{pattern: 'test/fixtures', origin: 'repository'}]);
	}
});

test('fleet honors repository-local skip with its reason and trusts local verification only when enabled', async (context) => {
	const {root, env, source} = await fleetFixture(context, {trustRepositoryConfig: true});
	await writeFile(
		join(source, 'dependency-maintainer.config.json'),
		JSON.stringify({
			verify: ['npm', 'run', 'verify'],
			skip: {reason: 'Configuration and benchmark fixtures only.'},
		}),
	);
	await exec('git', ['add', 'dependency-maintainer.config.json'], {cwd: source});
	await exec('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'skip repository'], {
		cwd: source,
	});
	const skipped = await run(root, env, 'fleet', 'check', '--json');
	assert.equal(skipped.code, 0, skipped.stderr || skipped.stdout);
	const report = fleetReport.parse(JSON.parse(skipped.stdout));
	const sample = report.repositories.find(({name}) => name === 'sample-repo');
	assert.equal(sample?.status, 'skipped');
	assert.equal(sample?.reason, 'Configuration and benchmark fixtures only.');
	const detailed = await run(root, env, 'fleet', 'check', '--no-html');
	assert.equal(detailed.code, 0, detailed.stderr || detailed.stdout);
	assert.match(detailed.stdout, /Skipped\s+3/);
});

test('fleet reports configured global skip reasons', async (context) => {
	const {root, env} = await fleetFixture(context, {skip: {'sample-repo': {reason: 'Handled by another process.'}}});
	const checked = await run(root, env, 'fleet', 'check', '--json');
	assert.equal(checked.code, 0, checked.stderr || checked.stdout);
	const report = fleetReport.parse(JSON.parse(checked.stdout));
	const sample = report.repositories.find(({name}) => name === 'sample-repo');
	assert.equal(sample?.status, 'skipped');
	assert.equal(sample?.reason, 'Handled by another process.');
});

test('fleet inventory reports private, archived, and fork state without cloning', async (context) => {
	const {root, env} = await fleetFixture(context);
	const listed = await run(root, env, 'fleet', 'inventory', '--json');
	assert.equal(listed.code, 0, listed.stderr || listed.stdout);
	const inventory = z
		.object({
			owner: z.string(),
			repositories: z.array(z.object({name: z.string(), private: z.boolean(), archived: z.boolean(), fork: z.boolean()})),
		})
		.parse(JSON.parse(listed.stdout));
	assert.deepEqual(
		inventory.repositories.map(({name, private: isPrivate, archived}) => ({name, private: isPrivate, archived})),
		[
			{name: 'archived-repo', private: false, archived: true},
			{name: 'private-repo', private: true, archived: false},
			{name: 'sample-repo', private: false, archived: false},
		],
	);
});
