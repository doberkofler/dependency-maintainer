import {strict as assert} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

import {test} from 'vitest';

import {readFleetConfig} from '../src/fleetConfig.js';
import {type Repository} from '../src/github.js';
import {ensureWorkingCopy, managedWorkingCopyPath, resolveWorkingCopy} from '../src/workingCopy.js';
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

test('working-copy resolution prefers configured paths and validates discovered siblings by remote', async (context) => {
	const parent = await temporary(context);
	const root = join(parent, 'fleet-config');
	await mkdir(root);
	const config = await readFleetConfig(root, undefined);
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

test('managed working copies are cloned on demand and later calls preserve local edits', async (context) => {
	const source = await temporary(context);
	await initializeRepository(source, 'https://github.example/owner/alpha.git');
	const root = await temporary(context);
	const config = await readFleetConfig(root, undefined);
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

test('managed working-copy helpers reject unavailable configured paths and unsafe repository paths', async (context) => {
	const root = await temporary(context);
	const config = await readFleetConfig(root, undefined);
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
