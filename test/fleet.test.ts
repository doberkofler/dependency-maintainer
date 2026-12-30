import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {createServer, type Server as HttpServer} from 'node:http';
import {createServer as createNetServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {type TestContext, test} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';

import {z} from 'zod';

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
			checks: z.string(),
			latestRelease: z.object({tag: z.string(), url: z.string()}).nullable(),
			totals: z.object({outdated: z.number(), eligible: z.number()}),
			findings: z.array(z.object({package: z.string(), current: z.string(), latest: z.string(), target: z.string().optional()})),
			problems: z.array(z.unknown()),
		}),
	),
});

async function temporary(context: TestContext): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), 'dependency-maintainer-fleet-'));
	context.after(() => rm(root, {force: true, recursive: true}));
	return root;
}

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
	context.after(() => close(server));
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
	context.after(() => close(server));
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
};

async function fleetFixture(context: TestContext, options: FleetOptions = {}): Promise<{root: string; env: Record<string, string>}> {
	const root = await temporary(context);
	const registry = await registryServer(context);
	const source = await sourceCheckout(context, registry.url, options.brokenManifest ?? false);
	registry.publish();
	const api = await githubServer(context, `file://${source}`);
	const config = {
		owner: 'fleet-owner',
		concurrency: 1,
		checkout: join(root, 'checkouts'),
		scan: {},
		...(options.scanOverrides === undefined ? {} : {repositories: {scanOverrides: options.scanOverrides}}),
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
		env: {
			GITHUB_TOKEN: 'test-token',
			GITHUB_API_URL: api,
			...(options.mail === undefined ? {} : {SMTP_HOST: '127.0.0.1', SMTP_PORT: String(options.mail.port), SMTP_SECURE: 'false'}),
		},
	};
}

await test('fleet check writes report.html in the working directory and preserves it when output is suppressed', async (context) => {
	const cwd = await temporary(context);
	const root = await temporary(context);
	const env = {GITHUB_API_URL: await githubServer(context, 'unused'), GITHUB_TOKEN: 'test-token'};
	const path = join(cwd, 'report.html');
	await writeFile(join(root, 'dependency-maintainer.fleet.json'), '{"owner":"other-org"}');
	await writeFile(path, 'old report');
	const checked = await run(cwd, env, 'fleet', 'check', '--root', root);
	assert.equal(checked.code, 0, checked.stderr);
	assert.match(checked.stderr, /HTML report: .*report\.html/);
	assert.match(await readFile(path, 'utf8'), /Dependency maintenance digest/);
	await assert.rejects(readFile(join(root, 'report.html')), {code: 'ENOENT'});

	await writeFile(path, 'keep this report');
	for (const option of ['--no-html', '--json']) {
		const result = await run(cwd, env, 'fleet', 'check', '--root', root, option);
		assert.equal(result.code, 0, result.stderr);
		assert.match(result.stdout, /other-org/);
		assert.doesNotMatch(result.stderr, /HTML report:/);
		assert.equal(await readFile(path, 'utf8'), 'keep this report');
	}
});

await test('--no-html is exclusive to fleet check and conflicts with --html', async (context) => {
	const root = await temporary(context);
	for (const args of [['fleet', 'check', '--html', 'digest.html'], ['fleet', 'inventory'], ['check']]) {
		const result = await run(root, {GITHUB_TOKEN: '', PATH: root}, ...args, '--no-html');
		assert.equal(result.code, 1);
		assert.match(result.stderr, /Use --no-html only with fleet check and without --html/);
	}
});

await test('--open launches the saved report as one argument only on an interactive terminal', async (context) => {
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
		assert.equal((await readFile(join(root, 'opened'), 'utf8')).trim(), await realpath(join(root, path)));
	}
	await rm(launcher);
	const failed = await run(root, tty, ...args);
	assert.equal(failed.code, 0, failed.stderr);
	assert.match(failed.stderr, /could not open the saved report/);
	assert.match(await readFile(join(root, 'report.html'), 'utf8'), /Dependency maintenance digest/);
});

await test('--open requires a local report before scanning', async (context) => {
	const root = await temporary(context);
	for (const args of [['fleet', 'check', '--no-html'], ['fleet', 'check', '--json'], ['fleet', 'inventory'], ['check']]) {
		const result = await run(root, {GITHUB_TOKEN: '', PATH: root}, ...args, '--open');
		assert.equal(result.code, 1);
		assert.match(result.stderr, /--open requires a local HTML report/);
	}
});

await test('report links encode the file URL and keep the readable path in plain logs', async (context) => {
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

await test('interactive fleet checks show live stages, active counts, and a final summary without changing JSON', async (context) => {
	const {root, env} = await fleetFixture(context, {withConfig: false});
	const checked = await run(root, {...env, ...(await terminalEnv(root))}, 'fleet', 'check', '--json');
	assert.equal(checked.code, 0, checked.stderr);
	assert.equal(fleetReport.parse(JSON.parse(checked.stdout)).repositories.length, 3);
	assert.match(checked.stderr, /Authenticating with GitHub.*Discovering repositories.*Found 3 repositories.*2 active, 1 skipped/s);
	assert.match(checked.stderr, /0\/2.*private-repo.*Refreshing checkout/s);
	assert.match(checked.stderr, /sample-repo.*Checking dependencies/s);
	assert.match(checked.stderr, /2\/2.*100%/);
	assert.match(checked.stderr, /Scan completed in .*2 updates available.*1 skipped/s);
	assert.doesNotMatch(checked.stderr, /archived-repo|test-token/);
});

await test('fleet progress stays out of CI and redirected output', async (context) => {
	const root = await temporary(context);
	const env = {GITHUB_API_URL: await githubServer(context, 'unused'), GITHUB_TOKEN: 'test-token', CI: ''};
	for (const source of [env, {...env, ...(await terminalEnv(root)), CI: 'true'}]) {
		const result = await run(root, source, 'fleet', 'check', '--owner', 'other-org', '--no-html');
		assert.equal(result.code, 0, result.stderr);
		assert.equal(result.stderr, '');
		assert.match(result.stdout, /0 active/);
	}
});

await test('fleet check defaults to the authenticated owner and renders a digest without a config file', async (context) => {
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
	await writeFile('/tmp/fleet-debug.json', JSON.stringify(report.repositories, null, 2));
	const sample = report.repositories.find(({name}) => name === 'sample-repo');
	assert(sample);
	assert.equal(sample.checks, 'success');
	assert.equal(sample.latestRelease?.tag, 'v1.2.3');
	assert.deepEqual(
		sample.findings.map(({package: dependency, current, latest, target}) => ({dependency, current, latest, target})),
		[{dependency: packageName, current: '1.0.0', latest: '2.0.0', target: '1.1.0'}],
	);
	assert.equal(sample.totals.outdated, 1);
	assert.equal(sample.totals.eligible, 1);
	const html = await readFile(htmlPath, 'utf8');
	assert.match(html, /Dependency maintenance digest/);
	assert.match(html, /sample-repo/);
	assert.match(html, /Updates available/);
	assert.match(html, new RegExp(packageName));
	assert.match(html, /href="#repo-sample-repo"/);
	assert.match(html, /<section id="repo-sample-repo"/);
	assert.match(html, /<section id="repo-archived-repo"/);
	assert.match(html, /<section id="repo-private-repo"/);
	assert.match(html, /View on GitHub/);
	assert.match(html, />Prod</);
});

await test('fleet refreshes a reused checkout from the current account even if its cached origin differs', async (context) => {
	const {root, env} = await fleetFixture(context);
	const cached = join(root, 'checkouts', 'sample-repo');
	await exec('git', ['init', '-b', 'main', cached]);
	await exec('git', ['remote', 'add', 'origin', join(root, 'previous-owner')], {cwd: cached});
	const checked = await run(root, env, 'fleet', 'check', '--json');
	assert.equal(checked.code, 0, checked.stderr || checked.stdout);
	const report = fleetReport.parse(JSON.parse(checked.stdout));
	assert.equal(report.repositories.find(({name}) => name === 'sample-repo')?.status, 'updates');
});

await test('fleet inventory uses the GitHub CLI login when no token or config is supplied', async (context) => {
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

await test('fleet reports login instructions without exposing gh output and protects custom API endpoints', async (context) => {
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

await test('fleet uses the explicit token and resolves owner from the CLI, configuration, then GitHub', async (context) => {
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

await test('fleet rejects missing explicit files and invalid default configuration before authentication', async (context) => {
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

await test('fleet check emails the HTML digest over SMTP', async (context) => {
	const mailbox = await smtpServer();
	context.after(() => close(mailbox.server));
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

await test('fleet check postpones deferred dependencies without demanding attention', async (context) => {
	const {root, env} = await fleetFixture(context);
	const htmlPath = join(root, 'reports', 'deferred.html');
	const checked = await run(root, env, 'fleet', 'check', '--json', '--html', htmlPath, '--defer', packageName);
	assert.equal(checked.code, 0, checked.stderr || checked.stdout);
	const report = fleetReport.parse(JSON.parse(checked.stdout));
	assert.deepEqual(
		report.repositories.map(({name, status}) => ({name, status})),
		[
			{name: 'archived-repo', status: 'skipped'},
			{name: 'private-repo', status: 'deferred'},
			{name: 'sample-repo', status: 'deferred'},
		],
	);
	const html = await readFile(htmlPath, 'utf8');
	assert.match(html, /Postponed/);
	assert.match(html, /Nothing needs attention\./);
});

await test('fleet applies repository scan overrides and reports each problem once', async (context) => {
	const {root, env} = await fleetFixture(context, {
		brokenManifest: true,
		scanOverrides: {'sample-repo': {exclude: ['test/fixtures']}},
	});
	const checked = await run(root, {...env, ...(await terminalEnv(root)), NO_COLOR: '1'}, 'fleet', 'check', '--json');
	assert.equal(checked.code, 2, checked.stderr || checked.stdout);
	assert.match(checked.stderr, /Scan incomplete after .*1 with scan errors/s);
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
	assert.deepEqual(privateRepository.problems, [{project: 'test/fixtures/broken', message: 'No npm or pnpm manager evidence.'}]);
});

await test('fleet inventory reports private, archived, and fork state without cloning', async (context) => {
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
