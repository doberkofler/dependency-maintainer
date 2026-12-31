import {strict as assert} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdir, readFile, stat, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

import {test} from 'vitest';

import {readFleetConfig} from '../src/fleetConfig.js';
import {type Repository} from '../src/github.js';
import {
	cleanupManagedWorkingCopy,
	discoverWorkingCopies,
	ensureWorkingCopy,
	managedWorkingCopyPath,
	resolveWorkingCopy,
} from '../src/workingCopy.js';
import {temporary} from './temporary.js';

const exec = promisify(execFile);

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

async function git(cwd: string, ...args: string[]): Promise<string> {
	const {stdout} = await exec('git', args, {cwd, env: {...process.env}});
	return stdout.trim();
}

async function initializeRepository(directory: string, remote: string): Promise<void> {
	await mkdir(directory, {recursive: true});
	await git(directory, 'init', '-b', 'main');
	await git(directory, 'remote', 'add', 'origin', remote);
	await writeFile(join(directory, 'package.json'), '{"private":true}\n');
	await git(directory, 'add', '.');
	await git(directory, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'fixture');
}

test('working-copy resolution prefers configured paths and validates discovered checkouts by remote', async (context) => {
	const parent = await temporary(context);
	const root = join(parent, 'fleet-config');
	await mkdir(root);
	const base = await readFleetConfig(root, undefined);
	const config = {...base, discoveryRoots: [parent]};
	const signal = new AbortController().signal;
	const configuredPath = join(root, 'custom', 'alpha');
	await mkdir(configuredPath, {recursive: true});
	const configured = await resolveWorkingCopy(root, {...config, localPaths: {alpha: 'custom/alpha'}}, repository('alpha'), signal);
	assert.deepEqual(configured, {kind: 'configured', path: configuredPath, ready: true});

	const sibling = join(parent, 'beta');
	await initializeRepository(sibling, 'git@github.example:owner/beta.git');
	const discovered = await resolveWorkingCopy(root, config, repository('beta'), signal);
	assert.deepEqual(discovered, {kind: 'discovered', path: sibling, ready: true});

	const mismatched = join(parent, 'gamma');
	await initializeRepository(mismatched, 'https://github.example/other/gamma.git');
	const managed = await resolveWorkingCopy(root, config, repository('gamma'), signal);
	assert.deepEqual(managed, {
		kind: 'managed',
		path: managedWorkingCopyPath(root, repository('gamma')),
		ready: false,
	});
});

test('working-copy discovery searches configured roots recursively and skips excluded directories and symlinks', async (context) => {
	const base = await temporary(context);
	const root = join(base, 'fleet-config');
	await mkdir(root);
	const settings = await readFleetConfig(root, undefined);
	const config = {...settings, discoveryRoots: [base]};
	const signal = new AbortController().signal;
	const nested = join(base, 'private', 'renamed-checkout');
	await initializeRepository(nested, 'git@github.example:owner/nested.git');
	const discovered = await resolveWorkingCopy(root, config, repository('nested'), signal);
	assert.deepEqual(discovered, {kind: 'discovered', path: nested, ready: true});

	const excludedDirectories = [
		join(base, '.hidden', 'hidden'),
		join(base, '.dependency-maintainer', 'workspaces', 'owner', 'managed'),
		join(base, 'node_modules', 'dependency'),
		join(base, 'dist', 'built'),
		join(base, 'build', 'compiled'),
		...(process.platform === 'darwin' ? [join(base, 'Library', 'cached')] : []),
		...(process.platform === 'win32' ? [join(base, 'AppData', 'Roaming')] : []),
	];
	for (const [index, directory] of excludedDirectories.entries()) {
		await initializeRepository(directory, `https://github.example/owner/excluded-${index}.git`);
	}
	for (const [index] of excludedDirectories.entries()) {
		const managed = await resolveWorkingCopy(root, config, repository(`excluded-${index}`), signal);
		assert.equal(managed.kind, 'managed');
	}

	const outside = join(await temporary(context), 'outside');
	await initializeRepository(outside, 'https://github.example/owner/linked.git');
	await symlink(outside, join(base, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
	const linked = await resolveWorkingCopy(root, config, repository('linked'), signal);
	assert.equal(linked.kind, 'managed');
});

test('working-copy resolution reports every matching local checkout instead of choosing one', async (context) => {
	const base = await temporary(context);
	const root = join(base, 'fleet-config');
	await mkdir(root);
	const settings = await readFleetConfig(root, undefined);
	const config = {...settings, discoveryRoots: [base]};
	const signal = new AbortController().signal;
	const first = join(base, 'z-checkout');
	const second = join(base, 'a-checkout');
	await initializeRepository(first, 'https://github.example/owner/alpha.git');
	await initializeRepository(second, 'git@github.example:owner/alpha.git');
	const resolved = await resolveWorkingCopy(root, config, repository('alpha'), signal);
	assert.deepEqual(resolved, {
		kind: 'duplicate',
		path: second,
		ready: false,
		candidates: [second, first],
	});
	await assert.rejects(
		ensureWorkingCopy({root, config, repository: repository('alpha'), token: '', signal}),
		/Duplicate local working copies found/,
	);
});

test('working-copy discovery indexes configured roots once and reuses the result', async (context) => {
	const base = await temporary(context);
	const root = join(base, 'fleet-config');
	await mkdir(root);
	const settings = await readFleetConfig(root, undefined);
	const config = {...settings, discoveryRoots: [base]};
	const signal = new AbortController().signal;
	const discovery = await discoverWorkingCopies(root, config, signal);
	assert.equal(discovery.repositories.size, 0);

	const added = join(base, 'added');
	await initializeRepository(added, 'https://github.example/owner/added.git');
	const cached = await resolveWorkingCopy(root, config, repository('added'), signal, discovery);
	assert.equal(cached.kind, 'managed');
	const rescanned = await resolveWorkingCopy(root, config, repository('added'), signal);
	assert.deepEqual(rescanned, {kind: 'discovered', path: added, ready: true});
});

test('managed working copies are cloned on demand and later calls preserve local edits', async (context) => {
	const source = await temporary(context);
	await initializeRepository(source, 'https://github.example/owner/alpha.git');
	const root = await temporary(context);
	const config = {...(await readFleetConfig(root, undefined)), discoveryRoots: []};
	const repo = repository('alpha', {cloneUrl: pathToFileURL(source).href, url: 'https://github.example/owner/alpha'});
	const signal = new AbortController().signal;

	const created = await ensureWorkingCopy({root, config, repository: repo, token: '', signal});
	assert.equal(created.kind, 'managed');
	assert.equal(created.ready, true);
	assert.equal(created.path, managedWorkingCopyPath(root, repo));
	assert.match(await readFile(join(created.path, 'package.json'), 'utf8'), /private/);
	await stat(join(created.path, '.git'));

	await writeFile(join(created.path, 'package.json'), '{"private":true,"local":true}\n');
	const reused = await ensureWorkingCopy({root, config, repository: repo, token: '', signal});
	assert.equal(reused.ready, true);
	assert.match(await readFile(join(reused.path, 'package.json'), 'utf8'), /"local":true/);
});

test('managed working copies are removed only after their worktree is clean and commits are pushed', async (context) => {
	const parent = await temporary(context);
	const source = join(parent, 'source');
	await initializeRepository(source, 'https://github.example/owner/alpha.git');
	const origin = join(parent, 'origin.git');
	await git(parent, 'init', '--bare', '-b', 'main', origin);
	await git(source, 'remote', 'set-url', 'origin', origin);
	await git(source, 'push', '-u', 'origin', 'main');
	const root = await temporary(context);
	const config = {...(await readFleetConfig(root, undefined)), discoveryRoots: []};
	const repo = repository('alpha', {cloneUrl: pathToFileURL(origin).href, url: 'https://github.example/owner/alpha'});
	const signal = new AbortController().signal;
	const managed = await ensureWorkingCopy({root, config, repository: repo, token: '', signal});
	const cleanupOptions = {root, config, repository: repo, token: '', signal};

	await writeFile(join(managed.path, 'package.json'), '{"private":true,"dirty":true}\n');
	assert.equal(await cleanupManagedWorkingCopy(cleanupOptions), 'dirty');
	await stat(managed.path);

	await git(managed.path, 'checkout', '--', 'package.json');
	await git(managed.path, 'checkout', '-b', 'feature');
	await writeFile(join(managed.path, 'feature.txt'), 'unique work\n');
	await git(managed.path, 'add', 'feature.txt');
	await git(managed.path, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'feature work');
	await git(managed.path, 'checkout', 'main');
	assert.equal(await cleanupManagedWorkingCopy(cleanupOptions), 'unpushed');
	await git(managed.path, 'branch', '-D', 'feature');
	await writeFile(join(managed.path, 'package.json'), '{"private":true,"committed":true}\n');
	await git(managed.path, 'add', 'package.json');
	await git(managed.path, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'local update');
	assert.equal(await cleanupManagedWorkingCopy(cleanupOptions), 'unpushed');
	await stat(managed.path);

	await git(managed.path, 'push');
	assert.equal(await cleanupManagedWorkingCopy(cleanupOptions), 'removed');
	await assert.rejects(stat(managed.path), {code: 'ENOENT'});
});

test('managed working-copy helpers reject unavailable configured paths and unsafe repository paths', async (context) => {
	const root = await temporary(context);
	const config = {...(await readFleetConfig(root, undefined)), discoveryRoots: []};
	const signal = new AbortController().signal;
	const missing = await resolveWorkingCopy(root, {...config, localPaths: {alpha: 'missing'}}, repository('alpha'), signal);
	assert.equal(missing.kind, 'configured');
	assert.equal(missing.ready, false);
	await assert.rejects(
		ensureWorkingCopy({root, config: {...config, localPaths: {alpha: 'missing'}}, repository: repository('alpha'), token: '', signal}),
		/Local working copy is unavailable/,
	);
	assert.throws(() => managedWorkingCopyPath(root, repository('alpha', {fullName: '../escape'})), /Invalid owner/);
});
