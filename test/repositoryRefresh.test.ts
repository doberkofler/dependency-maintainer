import {strict as assert} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

import {test} from 'vitest';

import {readFleetConfig} from '../src/fleetConfig.js';
import {type Repository} from '../src/github.js';
import {repositoryRefreshState} from '../src/repositoryRefresh.js';
import {type WorkingCopy} from '../src/workingCopy.js';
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

async function initializeRepository(directory: string): Promise<void> {
	await mkdir(directory, {recursive: true});
	await git(directory, 'init', '-b', 'main');
	await writeFile(join(directory, 'package.json'), '{"dependencies":{"example":"^1.0.0"}}\n');
	await writeFile(join(directory, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}\n');
	await git(directory, 'add', '.');
	await git(directory, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'initial');
}

test('refresh fingerprints react to uncommitted dependency inputs and scan configuration changes', async (context) => {
	const root = await temporary(context);
	const directory = join(root, 'alpha');
	const config = (await readFleetConfig(root, undefined)).scan;
	const signal = new AbortController().signal;
	const workingCopy: WorkingCopy = {kind: 'configured', path: directory, ready: true};
	await mkdir(directory, {recursive: true});
	await writeFile(join(directory, 'package.json'), '{"dependencies":{"example":"^1.0.0"}}\n');
	await writeFile(join(directory, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}\n');
	const probe = (scanConfig = config) =>
		repositoryRefreshState({
			root,
			checkout: '.dependency-maintainer/checkouts',
			repository: repository('alpha'),
			workingCopy,
			config: scanConfig,
			token: '',
			signal,
			checkRemote: true,
		});

	const initial = await probe();
	assert(initial.fingerprint);
	assert.equal(initial.remoteChanged, false);
	assert.equal((await probe()).fingerprint, initial.fingerprint);

	await writeFile(join(directory, 'package-lock.json'), '{"lockfileVersion":3,"packages":{"example":{"version":"1.0.1"}}}\n');
	const lockChanged = await probe();
	assert.notEqual(lockChanged.fingerprint, initial.fingerprint);
	await writeFile(join(directory, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}\n');
	assert.equal((await probe()).fingerprint, initial.fingerprint);

	await writeFile(join(directory, '.npmrc'), 'minimumReleaseAge=1440\n');
	assert.notEqual((await probe()).fingerprint, initial.fingerprint);
	await rm(join(directory, '.npmrc'));

	const configured = {...config, defer: [{package: 'example', to: '>=2', reason: 'Wait.'}]};
	assert.notEqual((await probe(configured)).fingerprint, initial.fingerprint);
	assert.equal((await probe()).fingerprint, initial.fingerprint);

	const missing = await repositoryRefreshState({
		root,
		checkout: '.dependency-maintainer/checkouts',
		repository: repository('missing'),
		workingCopy: {kind: 'configured', path: join(root, 'missing'), ready: false},
		config,
		token: '',
		signal,
		checkRemote: true,
	});
	assert.deepEqual(missing, {fingerprint: null, remoteChanged: true, reason: 'working copy is unavailable'});
});

test('managed refresh probes compare the cached commit with the remote default branch', async (context) => {
	const parent = await temporary(context);
	const remote = join(parent, 'remote');
	await initializeRepository(remote);
	const root = join(parent, 'fleet');
	await mkdir(root);
	const cache = join(root, '.dependency-maintainer', 'checkouts', 'alpha');
	await mkdir(join(root, '.dependency-maintainer', 'checkouts'), {recursive: true});
	await git(parent, 'clone', '--branch', 'main', pathToFileURL(remote).href, cache);
	const config = (await readFleetConfig(root, undefined)).scan;
	const signal = new AbortController().signal;
	const options = {
		root,
		checkout: '.dependency-maintainer/checkouts',
		repository: repository('alpha', {cloneUrl: pathToFileURL(remote).href}),
		workingCopy: {kind: 'managed', path: join(root, 'workspace'), ready: false} as const,
		config,
		token: '',
		signal,
	};
	const cached = await repositoryRefreshState({...options, checkRemote: true});
	assert(cached.fingerprint);
	assert.deepEqual(cached, {...cached, remoteChanged: false, reason: null});

	await writeFile(join(remote, 'package.json'), '{"dependencies":{"example":"^2.0.0"}}\n');
	await git(remote, 'add', '.');
	await git(remote, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'update');
	const remoteChanged = await repositoryRefreshState({...options, checkRemote: true});
	assert.equal(remoteChanged.fingerprint, cached.fingerprint);
	assert.equal(remoteChanged.remoteChanged, true);
	assert.equal(remoteChanged.reason, 'remote branch changed');
	const withoutRemoteCheck = await repositoryRefreshState({...options, checkRemote: false});
	assert.equal(withoutRemoteCheck.remoteChanged, false);
	assert.equal(withoutRemoteCheck.fingerprint, cached.fingerprint);

	const unprepared = await repositoryRefreshState({
		...options,
		repository: repository('beta'),
		workingCopy: {kind: 'managed', path: join(root, 'workspace-beta'), ready: false},
		checkRemote: true,
	});
	assert.deepEqual(unprepared, {fingerprint: null, remoteChanged: true, reason: 'checkout cache is not prepared'});
});
