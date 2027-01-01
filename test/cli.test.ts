import {strict as assert} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

import {test, type TestContext} from 'vitest';
import {z} from 'zod';

import {temporary} from './temporary.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const name = 'dependency-maintainer-fixture';
const fixtureReport = z.object({
	findings: z.array(z.object({id: z.string(), status: z.string(), current: z.string(), latest: z.string(), target: z.string().optional()})),
	problems: z.array(z.unknown()),
});

async function run(root: string, ...args: string[]): Promise<{stdout: string; stderr: string; code: number}> {
	return runWithEnvironment(root, {}, ...args);
}

async function runWithEnvironment(
	root: string,
	environment: Readonly<Record<string, string>>,
	...args: string[]
): Promise<{stdout: string; stderr: string; code: number}> {
	try {
		const result = await exec(process.execPath, [cli, '--root', root, ...args], {
			timeout: 45_000,
			env: {...process.env, ...environment},
		});
		return {...result, code: 0};
	} catch (error) {
		return z.object({stdout: z.string(), stderr: z.string(), code: z.number()}).parse(error);
	}
}

const OLD_RELEASE = '2024-01-01T00:00:00.000Z';

async function fixtureRegistry(
	testContext: TestContext,
	versions = ['1.0.0', '1.1.0', '2.0.0'],
): Promise<{url: string; publish: (times?: Readonly<Record<string, string>>) => void}> {
	const root = await temporary(testContext);
	const blobs = new Map<string, Buffer>();
	for (const version of versions) {
		const directory = join(root, version);
		const folder = join(directory, 'package');
		await mkdir(folder, {recursive: true});
		await writeFile(join(folder, 'package.json'), JSON.stringify({name, version}));
		const archive = join(directory, 'fixture.tgz');
		await exec('tar', ['-czf', archive, '-C', directory, 'package']);
		blobs.set(version, await readFile(archive));
	}

	let available = versions.slice(0, 1);
	let times: Readonly<Record<string, string>> = {};
	let url = '';
	const server = createServer((request, response) => {
		const version = request.url?.match(/^\/tarball\/([\d.]+)\.tgz$/)?.[1];
		const blob = version === undefined ? undefined : blobs.get(version);
		if (blob) {
			response.writeHead(200, {'content-type': 'application/octet-stream'}).end(blob);
		} else if (request.url === `/${name}`) {
			const metadata = {
				name,
				'dist-tags': {latest: available.at(-1)},
				versions: Object.fromEntries(available.map((item) => [item, {name, version: item, dist: {tarball: `${url}/tarball/${item}.tgz`}}])),
				time: Object.fromEntries(available.map((item) => [item, times[item] ?? OLD_RELEASE])),
			};
			response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(metadata));
		} else {
			response.writeHead(404).end();
		}
	});
	server.listen(0, '127.0.0.1');
	await new Promise<void>((ready, reject) => {
		server.once('listening', ready);
		server.once('error', reject);
	});
	testContext.onTestFinished(() => {
		server.closeAllConnections();
		return new Promise<void>((closed, reject) => {
			server.close((error) => {
				if (error) {
					reject(error);
				} else {
					closed();
				}
			});
		});
	});
	const address = server.address();
	assert(address && typeof address !== 'string');
	url = `http://127.0.0.1:${address.port}`;
	return {
		url,
		publish: (published = {}) => {
			available = versions;
			times = published;
		},
	};
}

async function initializeGit(context: TestContext, root: string, files: readonly string[]): Promise<string> {
	const remote = await temporary(context);
	await exec('git', ['init', '--bare', remote]);
	await exec('git', ['init', '-b', 'main'], {cwd: root});
	await exec('git', ['config', 'user.name', 'Fixture'], {cwd: root});
	await exec('git', ['config', 'user.email', 'fixture@example.com'], {cwd: root});
	await exec('git', ['add', '--', ...files], {cwd: root});
	await exec('git', ['commit', '-m', 'fixture'], {cwd: root});
	await exec('git', ['remote', 'add', 'origin', remote], {cwd: root});
	await exec('git', ['push', '-u', 'origin', 'main'], {cwd: root});
	return remote;
}

test('npm leaves failed updates in place and commits and pushes a verified update', async (context) => {
	const registry = await fixtureRegistry(context);
	const root = await temporary(context);
	const manifest = join(root, 'package.json');
	const lock = join(root, 'package-lock.json');
	const config = join(root, 'dependency-maintainer.config.json');
	const npmrc = join(root, '.npmrc');
	await writeFile(npmrc, `registry=${registry.url}\ncache=${join(root, '.cache')}\n`);
	const manifestText = `{"private":true,"dependencies":{"${name}":"^1.0.0"}}\n`;
	await writeFile(manifest, manifestText);
	await exec('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], {cwd: root});
	const originalLock = await readFile(lock, 'utf8');
	const originalNpmrc = await readFile(npmrc, 'utf8');
	const remote = await initializeGit(context, root, ['package.json', 'package-lock.json', '.npmrc']);
	registry.publish();
	await writeFile(config, JSON.stringify({verify: ['node', '-e', 'throw new Error("verification rejected")']}));

	const report = await run(root, 'check', '--json', '--html', join(root, 'report.html'));
	assert.equal(report.code, 0, report.stderr || report.stdout);
	const data = fixtureReport.parse(JSON.parse(report.stdout));
	assert.equal(data.problems.length, 0);
	assert.deepEqual(data.findings, [{id: `.:dependencies:${name}`, status: 'update', current: '1.0.0', target: '2.0.0', latest: '2.0.0'}]);
	assert.match(await readFile(join(root, 'report.html'), 'utf8'), /1\.0\.0.*2\.0\.0/);
	const explanation = await run(root, 'explain', `.:dependencies:${name}`);
	assert.equal(explanation.code, 0, explanation.stderr);
	assert.match(explanation.stdout, /1\.0\.0 → 2\.0\.0 \[candidate: 2\.0\.0\]/);
	assert.match(explanation.stdout, /1 outdated, 1 eligible/);
	const preview = await run(root, 'update', '--all');
	assert.equal(preview.code, 0, preview.stderr);
	assert.match(preview.stdout, /1\.0\.0 → 2\.0\.0/);
	assert.equal(await readFile(lock, 'utf8'), originalLock);

	const rejected = await run(root, 'update', '--all', '--apply');
	assert.equal(rejected.code, 1, rejected.stderr || rejected.stdout);
	assert.match(rejected.stderr, /verification rejected/);
	assert.match(await readFile(lock, 'utf8'), /"version": "2\.0\.0"/);
	assert.match(await readFile(manifest, 'utf8'), /"\^2\.0\.0"/);
	assert.equal((await exec('git', ['log', '-1', '--format=%s'], {cwd: root})).stdout.trim(), 'fixture');
	await exec('git', ['checkout', '--', 'package-lock.json', 'package.json'], {cwd: root});

	const editDuringVerification = `require('node:fs').appendFileSync(${JSON.stringify(npmrc)}, '# concurrent edit\\n')`;
	await writeFile(config, JSON.stringify({verify: ['node', '-e', editDuringVerification]}));
	const raced = await run(root, 'update', '--all', '--apply');
	assert.equal(raced.code, 1, raced.stderr || raced.stdout);
	assert.match(raced.stderr, /File changed during the update: .*\.npmrc/);
	assert.match(await readFile(npmrc, 'utf8'), /# concurrent edit/);
	assert.match(await readFile(lock, 'utf8'), /"version": "2\.0\.0"/);
	await writeFile(npmrc, originalNpmrc);
	await exec('git', ['checkout', '--', 'package-lock.json', 'package.json'], {cwd: root});

	const verifiesVersion = `if (require('${name}/package.json').version !== '2.0.0') process.exit(1)`;
	await writeFile(config, JSON.stringify({verify: ['node', '-e', verifiesVersion]}));
	const applied = await run(root, 'update', `.:dependencies:${name}`, '--apply');
	assert.equal(applied.code, 0, applied.stderr || applied.stdout);
	assert.match(applied.stdout, /Updated package-lock\.json/);
	assert.match(applied.stdout, /Updated package\.json/);
	assert.match(applied.stdout, /Committed and pushed verified changes\./);
	assert.match(await readFile(lock, 'utf8'), /"version": "2\.0\.0"/);
	assert.match(await readFile(manifest, 'utf8'), /"\^2\.0\.0"/);
	assert.equal((await exec('git', ['log', '-1', '--format=%s'], {cwd: root})).stdout.trim(), 'chore(deps): update dependencies');
	const status = (await exec('git', ['status', '--porcelain', '--untracked-files=no'], {cwd: root})).stdout.trim();
	assert.equal(status, '');
	const remoteHead = (await exec('git', ['--git-dir', remote, 'rev-parse', 'main'])).stdout.trim();
	const localHead = (await exec('git', ['rev-parse', 'HEAD'], {cwd: root})).stdout.trim();
	assert.equal(remoteHead, localHead);

	const missing = await run(root, 'update', '.:dependencies:missing-a', '.:dependencies:missing-b');
	assert.equal(missing.code, 1);
	assert.match(missing.stderr, /No current findings with IDs \.:dependencies:missing-a, \.:dependencies:missing-b\./);
});

test('--apply requires a clean synchronized Git checkout and refuses collateral changes', async (context) => {
	const registry = await fixtureRegistry(context);
	const root = await temporary(context);
	const manifest = join(root, 'package.json');
	const config = join(root, 'dependency-maintainer.config.json');
	await writeFile(join(root, '.npmrc'), `registry=${registry.url}\ncache=${join(root, '.cache')}\n`);
	await writeFile(join(root, 'README.md'), 'fixture\n');
	await writeFile(manifest, JSON.stringify({private: true, dependencies: {[name]: '^1.0.0'}}));
	await writeFile(config, JSON.stringify({verify: ['node', '-e', '']}));
	await exec('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], {cwd: root});
	registry.publish();
	const update = async (): Promise<{code: number; stderr: string; stdout: string}> =>
		run(root, 'update', `.:dependencies:${name}`, '--apply');

	const nonGit = await update();
	assert.equal(nonGit.code, 1);
	assert.match(nonGit.stderr, /expected a Git working copy/);

	const remote = await initializeGit(context, root, ['package.json', 'package-lock.json', '.npmrc', 'README.md']);
	await writeFile(join(root, '.npmrc'), `registry=${registry.url}\ncache=${join(root, '.cache')}\n# dirty\n`);
	const dirty = await update();
	assert.equal(dirty.code, 1);
	assert.match(dirty.stderr, /working tree has uncommitted changes/);
	await exec('git', ['checkout', '--', '.npmrc'], {cwd: root});

	await exec('git', ['checkout', '--detach', 'HEAD'], {cwd: root});
	const detached = await update();
	assert.equal(detached.code, 1);
	assert.match(detached.stderr, /detached HEAD cannot be pushed/);
	await exec('git', ['checkout', 'main'], {cwd: root});

	await exec('git', ['checkout', '-b', 'local-only'], {cwd: root});
	const noUpstream = await update();
	assert.equal(noUpstream.code, 1);
	assert.match(noUpstream.stderr, /has no upstream branch/);
	await exec('git', ['checkout', 'main'], {cwd: root});
	await exec('git', ['branch', '-D', 'local-only'], {cwd: root});

	await writeFile(join(root, 'README.md'), 'local commit\n');
	await exec('git', ['add', 'README.md'], {cwd: root});
	await exec('git', ['commit', '-m', 'local change'], {cwd: root});
	const unsynchronized = await update();
	assert.equal(unsynchronized.code, 1);
	assert.match(unsynchronized.stderr, /is not synchronized with origin\/main/);
	await exec('git', ['reset', '--hard', 'origin/main'], {cwd: root});

	const other = join(await temporary(context), 'clone');
	await exec('git', ['clone', '-b', 'main', remote, other]);
	await exec('git', ['config', 'user.name', 'Fixture'], {cwd: other});
	await exec('git', ['config', 'user.email', 'fixture@example.com'], {cwd: other});
	await writeFile(join(other, 'README.md'), 'remote change\n');
	await exec('git', ['add', 'README.md'], {cwd: other});
	await exec('git', ['commit', '-m', 'remote change'], {cwd: other});
	await exec('git', ['push'], {cwd: other});
	const stale = await update();
	assert.equal(stale.code, 1);
	assert.match(stale.stderr, /is not synchronized with origin\/main/);
	assert.match(stale.stderr, /1 commit behind origin\/main/);
	await exec('git', ['reset', '--hard', 'origin/main'], {cwd: root});

	await mkdir(join(root, '.dependency-maintainer.lock'));
	const locked = await update();
	assert.equal(locked.code, 1);
	assert.match(locked.stderr, /Could not acquire update lock/);
	await rm(join(root, '.dependency-maintainer.lock'), {recursive: true, force: true});

	await writeFile(
		config,
		JSON.stringify({verify: ['node', '-e', `require('node:fs').appendFileSync('README.md', 'changed during verification\\n')`]}),
	);
	const collateral = await update();
	assert.equal(collateral.code, 1);
	assert.match(collateral.stderr, /Verification changed files outside the selected dependency inputs: README\.md/);
	assert.match(await readFile(join(root, 'README.md'), 'utf8'), /changed during verification/);
	assert.match(await readFile(join(root, 'package-lock.json'), 'utf8'), /"version": "2\.0\.0"/);
	const localHead = (await exec('git', ['rev-parse', 'HEAD'], {cwd: root})).stdout.trim();
	assert.equal(localHead, (await exec('git', ['rev-parse', 'origin/main'], {cwd: root})).stdout.trim());
	assert.equal((await exec('git', ['--git-dir', remote, 'rev-parse', 'main'])).stdout.trim(), localHead);
});

test('--defer defers matching updates for a single run', async (context) => {
	const registry = await fixtureRegistry(context);
	const root = await temporary(context);
	await writeFile(join(root, '.npmrc'), `registry=${registry.url}\ncache=${join(root, '.cache')}\n`);
	await writeFile(join(root, 'package.json'), JSON.stringify({private: true, dependencies: {[name]: '^1.0.0'}}));
	await writeFile(join(root, 'dependency-maintainer.config.json'), JSON.stringify({verify: ['node', '-e', '']}));
	await exec('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], {cwd: root});
	registry.publish();
	const findings = z.object({findings: z.array(z.object({status: z.string(), target: z.string().optional(), reason: z.string()}))});
	const lowerTarget = findings.parse(JSON.parse((await run(root, 'check', '--json', '--defer', `${name}@2`)).stdout));
	assert.equal(lowerTarget.findings[0]?.status, 'update');
	assert.equal(lowerTarget.findings[0]?.target, '1.1.0');
	assert.match(lowerTarget.findings[0]?.reason ?? '', /Deferred by --defer/);
	const deferred = findings.parse(JSON.parse((await run(root, 'check', '--json', '--defer', name)).stdout));
	assert.equal(deferred.findings[0]?.status, 'deferred');
	assert.equal(deferred.findings[0]?.target, undefined);
	assert.equal(deferred.findings[0]?.reason, 'Deferred by --defer.');
	const invalid = await run(root, 'check', '--defer', `${name}@`);
	assert.equal(invalid.code, 1);
	assert.match(invalid.stderr, /Invalid --defer value/);
});

test('workspace links are reported without requiring review', async (context) => {
	const registry = await fixtureRegistry(context);
	const root = await temporary(context);
	await writeFile(join(root, '.npmrc'), `registry=${registry.url}\nstore-dir=.store\n`);
	await writeFile(join(root, 'package.json'), JSON.stringify({name: 'example-root', private: true}));
	await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
	await mkdir(join(root, 'packages', 'lib'), {recursive: true});
	await writeFile(join(root, 'packages', 'lib', 'package.json'), JSON.stringify({name: 'lib', version: '1.0.0'}));
	await mkdir(join(root, 'packages', 'app'), {recursive: true});
	await writeFile(
		join(root, 'packages', 'app', 'package.json'),
		JSON.stringify({name: 'app', dependencies: {lib: 'workspace:*', [name]: '1.0.0'}}),
	);
	await writeFile(join(root, 'dependency-maintainer.config.json'), JSON.stringify({verify: ['node', '-e', '']}));
	await exec('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], {cwd: root});
	registry.publish();
	const report = z
		.object({
			findings: z.array(z.object({package: z.string(), status: z.string(), current: z.string().optional(), reason: z.string()})),
			problems: z.array(z.unknown()),
		})
		.parse(JSON.parse((await run(root, 'check', '--json')).stdout));
	assert.equal(report.problems.length, 0);
	const linked = report.findings.find(({package: dependency}) => dependency === 'lib');
	assert.equal(linked?.status, 'linked');
	assert.equal(linked?.current, undefined);
	assert.match(linked?.reason ?? '', /Local package link/);
	const update = report.findings.find(({package: dependency}) => dependency === name);
	assert.equal(update?.status, 'update');
});

test('pnpm applies a selected workspace member update and verifies from the lockfile owner', async (context) => {
	const registry = await fixtureRegistry(context);
	const root = await temporary(context);
	await writeFile(join(root, '.npmrc'), `registry=${registry.url}\nstore-dir=.store\n`);
	await writeFile(join(root, 'package.json'), '{"name":"example-root","private":true}\n');
	await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
	for (const member of ['web', 'api']) {
		const path = join(root, 'packages', member);
		await mkdir(path, {recursive: true});
		await writeFile(join(path, 'package.json'), JSON.stringify({name: member, dependencies: {[name]: '1.0.0'}}));
	}
	await exec('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], {cwd: root});
	await initializeGit(context, root, [
		'.npmrc',
		'package.json',
		'pnpm-workspace.yaml',
		'pnpm-lock.yaml',
		'packages/web/package.json',
		'packages/api/package.json',
	]);
	registry.publish();
	const requireWebVersion = `if(require('./packages/web/node_modules/${name}/package.json').version !== '2.0.0') process.exit(1)`;
	await writeFile(
		join(root, 'dependency-maintainer.config.json'),
		JSON.stringify({verifyByProject: {'.': ['node', '-e', requireWebVersion]}}),
	);
	const discovered = await run(root, 'discover');
	assert.equal(discovered.code, 0, discovered.stderr || discovered.stdout);
	assert.match(discovered.stdout, /packages\/web {2}pnpm · root \./);
	await mkdir(join(root, 'outside'));
	await writeFile(join(root, 'outside/package.json'), '{');
	const applied = await run(root, 'update', '--all', '--project', 'packages/web', '--apply');
	assert.equal(applied.code, 0, applied.stderr || applied.stdout);
	assert.match(applied.stdout, /Updated packages\/web\/package\.json/);
	assert.match(await readFile(join(root, 'packages/web/package.json'), 'utf8'), /"2\.0\.0"/);
	assert.match(await readFile(join(root, 'packages/api/package.json'), 'utf8'), /"1\.0\.0"/);
	assert.match(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8'), /specifier: 2\.0\.0/);
});

test('pnpm catalogs are scanned and updated once for all workspace members', async (context) => {
	const registry = await fixtureRegistry(context);
	const root = await temporary(context);
	await writeFile(join(root, '.npmrc'), `registry=${registry.url}\nstore-dir=.store\n`);
	await writeFile(join(root, 'package.json'), '{"name":"example-root","private":true}\n');
	await writeFile(join(root, 'pnpm-workspace.yaml'), `packages:\n  - packages/*\n\ncatalog:\n  ${name}: 1.0.0\n`);
	for (const member of ['web', 'api']) {
		const path = join(root, 'packages', member);
		await mkdir(path, {recursive: true});
		await writeFile(join(path, 'package.json'), JSON.stringify({name: member, dependencies: {[name]: 'catalog:'}}));
	}
	await writeFile(join(root, 'dependency-maintainer.config.json'), JSON.stringify({verify: ['node', '-e', '']}));
	await exec('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], {cwd: root});
	await initializeGit(context, root, [
		'.npmrc',
		'package.json',
		'pnpm-workspace.yaml',
		'pnpm-lock.yaml',
		'packages/web/package.json',
		'packages/api/package.json',
	]);
	registry.publish();
	const checked = await run(root, 'check', '--json');
	assert.equal(checked.code, 0, checked.stderr || checked.stdout);
	const report = fixtureReport.parse(JSON.parse(checked.stdout));
	assert.equal(report.problems.length, 0);
	assert.deepEqual(
		report.findings
			.map((item) => ({id: item.id, status: item.status, current: item.current}))
			.sort((left, right) => left.id.localeCompare(right.id)),
		[
			{id: `packages/api:dependencies:${name}`, status: 'update', current: '1.0.0'},
			{id: `packages/web:dependencies:${name}`, status: 'update', current: '1.0.0'},
		],
	);
	const applied = await run(root, 'update', `packages/web:dependencies:${name}`, '--apply');
	assert.equal(applied.code, 0, applied.stderr || applied.stdout);
	assert.match(applied.stdout, /Updated pnpm-workspace\.yaml/);
	assert.match(await readFile(join(root, 'pnpm-workspace.yaml'), 'utf8'), new RegExp(`${name}: 2\\.0\\.0`));
	assert.match(await readFile(join(root, 'packages/web/package.json'), 'utf8'), /"catalog:"/);
	assert.match(await readFile(join(root, 'packages/api/package.json'), 'utf8'), /"catalog:"/);
	const lock = await readFile(join(root, 'pnpm-lock.yaml'), 'utf8');
	assert.match(lock, /specifier: 'catalog:'\n\s+version: 2\.0\.0/);
});

test('pnpm hides updates that are still inside the minimum release age', async (context) => {
	const registry = await fixtureRegistry(context, ['1.0.0', '1.1.0', '1.2.0']);
	const root = await temporary(context);
	await writeFile(join(root, '.npmrc'), `registry=${registry.url}\nstore-dir=.store\n`);
	await writeFile(join(root, 'package.json'), JSON.stringify({name: 'example', private: true, dependencies: {[name]: '1.0.0'}}));
	await writeFile(join(root, 'pnpm-workspace.yaml'), '');
	await writeFile(join(root, 'dependency-maintainer.config.json'), JSON.stringify({verify: ['node', '-e', '']}));
	await exec('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], {cwd: root});
	registry.publish({'1.1.0': OLD_RELEASE, '1.2.0': new Date().toISOString()});

	const report = z
		.object({
			findings: z.array(
				z.object({
					id: z.string(),
					status: z.string(),
					current: z.string(),
					latest: z.string(),
					target: z.string().optional(),
					reason: z.string(),
				}),
			),
			problems: z.array(z.unknown()),
		})
		.parse(JSON.parse((await run(root, 'check', '--json')).stdout));
	assert.equal(report.problems.length, 0);
	assert.equal(report.findings.length, 1);
	const [finding] = report.findings;
	assert.equal(finding?.target, '1.1.0');
	assert.equal(finding?.latest, '1.2.0');
	assert.equal(finding?.status, 'update');
	assert.match(finding?.reason ?? '', /1\.2\.0 is within the package manager minimum release age/);

	await writeFile(join(root, 'pnpm-workspace.yaml'), `minimumReleaseAgeExclude:\n  - ${name}\n`);
	const excluded = z
		.object({findings: z.array(z.object({latest: z.string(), target: z.string().optional(), reason: z.string()}))})
		.parse(JSON.parse((await run(root, 'check', '--json')).stdout));
	assert.equal(excluded.findings[0]?.target, '1.2.0');
	assert.doesNotMatch(excluded.findings[0]?.reason ?? '', /minimum release age/);

	await writeFile(join(root, 'pnpm-workspace.yaml'), `minimumReleaseAgeExclude:\n  - ${name}\n  - '!${name}'\n`);
	const reverted = z
		.object({findings: z.array(z.object({latest: z.string(), target: z.string().optional()}))})
		.parse(JSON.parse((await run(root, 'check', '--json')).stdout));
	assert.equal(reverted.findings[0]?.target, '1.1.0');
});

test('pnpm without a configured release age falls back to the CLI value', async (context) => {
	const registry = await fixtureRegistry(context, ['1.0.0', '1.1.0', '1.2.0']);
	const root = await temporary(context);
	const home = await temporary(context);
	await writeFile(join(root, '.npmrc'), `registry=${registry.url}\nstore-dir=.store\n`);
	await writeFile(join(root, 'package.json'), JSON.stringify({name: 'example', private: true, dependencies: {[name]: '1.0.0'}}));
	await writeFile(join(root, 'pnpm-workspace.yaml'), '');
	await writeFile(join(root, 'dependency-maintainer.config.json'), JSON.stringify({verify: ['node', '-e', '']}));
	await exec('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], {cwd: root});
	registry.publish({'1.1.0': OLD_RELEASE, '1.2.0': new Date().toISOString()});
	const environment = {HOME: home, XDG_CONFIG_HOME: join(home, '.config')};
	const findings = z.object({
		findings: z.array(z.object({latest: z.string(), target: z.string().optional(), reason: z.string()})),
		problems: z.array(z.unknown()),
	});

	const implicit = findings.parse(JSON.parse((await runWithEnvironment(root, environment, 'check', '--json')).stdout));
	assert.equal(implicit.problems.length, 0);
	assert.equal(implicit.findings[0]?.latest, '1.2.0');

	const matured = findings.parse(
		JSON.parse((await runWithEnvironment(root, environment, 'check', '--json', '--default-minimum-release-age', '1440')).stdout),
	);
	assert.equal(matured.problems.length, 0);
	assert.equal(matured.findings[0]?.target, '1.1.0');
	assert.match(matured.findings[0]?.reason ?? '', /1\.2\.0 is within the package manager minimum release age/);

	const immediate = findings.parse(
		JSON.parse((await runWithEnvironment(root, environment, 'check', '--json', '--default-minimum-release-age', '0')).stdout),
	);
	assert.equal(immediate.findings[0]?.target, '1.2.0');

	await writeFile(join(root, 'pnpm-workspace.yaml'), 'minimumReleaseAge: 0\n');
	const configured = findings.parse(
		JSON.parse((await runWithEnvironment(root, environment, 'check', '--json', '--default-minimum-release-age', '1440')).stdout),
	);
	assert.equal(configured.findings[0]?.target, '1.2.0');

	const invalid = await runWithEnvironment(root, environment, 'check', '--default-minimum-release-age', 'day');
	assert.equal(invalid.code, 1);
	assert.match(invalid.stderr, /Expected a non-negative integer/);

	const rejected = await run(root, 'discover', '--default-minimum-release-age', '0');
	assert.equal(rejected.code, 1);
	assert.match(rejected.stderr, /Usage: dependency-maintainer/);
});

test('incomplete checks write reports and refuse batch application', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'package.json'), '{"packageManager":"npm@12","dependencies":{"example":"1.0.0"}}');
	const checked = await run(root, 'check', '--json', '--html', join(root, 'reports', 'dependencies.html'));
	assert.equal(checked.code, 2, checked.stderr || checked.stdout);
	assert.equal(fixtureReport.parse(JSON.parse(checked.stdout)).problems.length, 1);
	assert.match(await readFile(join(root, 'reports', 'dependencies.html'), 'utf8'), /No supported lockfile/);
	const applied = await run(root, 'update', '--all', '--apply');
	assert.equal(applied.code, 2);
	assert.match(applied.stderr, /scan was incomplete/);
	const explanation = await run(root, 'explain', 'missing');
	assert.equal(explanation.code, 2);
	assert.match(explanation.stdout, /No supported lockfile/);
	const missing = await run(root, 'update', 'missing');
	assert.equal(missing.code, 2);
	assert.match(missing.stderr, /No current finding/);
	assert.match(missing.stdout, /No supported lockfile/);
});

test('linked and unsupported findings stay out of update eligibility', async (context) => {
	const root = await temporary(context);
	await writeFile(
		join(root, 'package.json'),
		JSON.stringify({
			packageManager: 'npm@12',
			dependencies: {local: 'file:../lib'},
			peerDependencies: {peer: 'npm:lib'},
		}),
	);
	const inventory = await run(root, 'discover');
	assert.match(inventory.stdout, /no lockfile · no verification/);
	const checked = await run(root, 'check', '--html', join(root, 'report.html'));
	assert.equal(checked.code, 0, checked.stderr);
	assert.match(checked.stdout, /0 outdated, 0 eligible/);
	assert.match(checked.stdout, /linked  .:dependencies:local/);
	const applied = await run(root, 'update', '.:peerDependencies:peer', '--apply');
	assert.equal(applied.code, 1);
	assert.match(applied.stdout, /unsupported.*peerDependencies:peer/);
	for (const command of ['explain', 'update']) {
		const missing = await run(root, command, 'missing');
		assert.equal(missing.code, 1);
		assert.match(missing.stderr, /No current finding/);
	}
});
