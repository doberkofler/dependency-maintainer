import {strict as assert} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';

import {test} from 'vitest';

import {gitReadiness} from '../src/gitReadiness.js';
import {temporary} from './temporary.js';

const exec = promisify(execFile);
const SIGNAL = new AbortController().signal;

async function git(cwd: string, ...args: string[]): Promise<string> {
	const {stdout} = await exec('git', args, {cwd, env: {...process.env}});
	return stdout.trim();
}

async function commit(directory: string, message: string): Promise<void> {
	await git(directory, 'add', '.');
	await git(directory, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', message);
}

async function fixture(context: Parameters<typeof temporary>[0]): Promise<{readonly local: string; readonly remote: string}> {
	const root = await temporary(context);
	const remote = join(root, 'remote.git');
	const local = join(root, 'local');
	await git(root, 'init', '--bare', '-b', 'main', remote);
	await mkdir(local);
	await git(local, 'init', '-b', 'main');
	await git(local, 'config', 'user.name', 'Fixture');
	await git(local, 'config', 'user.email', 'fixture@example.com');
	await writeFile(join(local, 'package.json'), '{"dependencies":{"example":"^1.0.0"}}\n');
	await commit(local, 'initial');
	await git(local, 'remote', 'add', 'origin', remote);
	await git(local, 'push', '-u', 'origin', 'main');
	return {local, remote};
}

test('git readiness reports a clean synchronized checkout and ignores untracked files', async (context) => {
	const {local} = await fixture(context);
	assert.deepEqual(await gitReadiness(local, SIGNAL), {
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
	await writeFile(join(local, 'untracked.txt'), 'untracked\n');
	const untracked = await gitReadiness(local, SIGNAL);
	assert.equal(untracked.ready, true);
	assert.equal(untracked.state, 'ready');
	assert.equal(untracked.untracked, 1);
});

test('git readiness fetches upstream before detecting incoming commits', async (context) => {
	const {local, remote} = await fixture(context);
	const other = join(local, '..', 'other');
	await git(local, 'clone', remote, other);
	await git(other, 'config', 'user.name', 'Fixture');
	await git(other, 'config', 'user.email', 'fixture@example.com');
	await writeFile(join(other, 'remote.txt'), 'remote\n');
	await commit(other, 'remote change');
	await git(other, 'push');
	const behind = await gitReadiness(local, SIGNAL);
	assert.equal(behind.ready, false);
	assert.equal(behind.state, 'behind');
	assert.equal(behind.behind, 1);
	assert.equal(await git(local, 'rev-parse', 'origin/main'), await git(other, 'rev-parse', 'HEAD'));
});

test('git readiness reports staged, modified, and untracked files together with sync blockers', async (context) => {
	const {local} = await fixture(context);
	await writeFile(join(local, 'staged.txt'), 'staged\n');
	await git(local, 'add', 'staged.txt');
	await writeFile(join(local, 'package.json'), '{"dependencies":{"example":"^1.1.0"}}\n');
	await writeFile(join(local, 'untracked.txt'), 'untracked\n');
	const dirty = await gitReadiness(local, SIGNAL);
	assert.equal(dirty.ready, false);
	assert.equal(dirty.state, 'uncommitted');
	assert.equal(dirty.staged, 1);
	assert.equal(dirty.modified, 1);
	assert.equal(dirty.untracked, 1);
	assert.equal(dirty.summary, '2 uncommitted changes');
	assert.equal(dirty.reason, 'Working tree has 2 uncommitted changes (1 staged change, 1 modified change).');
	await git(local, 'checkout', '--', 'package.json');
	await git(local, 'commit', '-m', 'staged update');
	await writeFile(join(local, 'untracked.txt'), 'still here\n');
	const ahead = await gitReadiness(local, SIGNAL);
	assert.equal(ahead.state, 'ahead');
	assert.equal(ahead.ahead, 1);
	assert.equal(ahead.untracked, 1);
	assert.equal(ahead.summary, '1 unpushed commit');
});

test('git readiness reports a fetch failure and preserves existing status counts', async (context) => {
	const {local} = await fixture(context);
	await writeFile(join(local, 'package.json'), '{"dependencies":{"example":"^1.1.0"}}\n');
	await git(local, 'remote', 'set-url', 'origin', join(local, '..', 'missing.git'));
	const unavailable = await gitReadiness(local, SIGNAL);
	assert.equal(unavailable.ready, false);
	assert.equal(unavailable.state, 'unavailable');
	assert.equal(unavailable.modified, 1);
	assert.equal(unavailable.summary, 'Cannot fetch origin/main');
	assert.match(unavailable.reason, /Could not refresh origin\/main/);
});

test('git readiness distinguishes uncommitted changes and unpushed commits', async (context) => {
	const {local} = await fixture(context);
	await writeFile(join(local, 'package.json'), '{"dependencies":{"example":"^1.1.0"}}\n');
	const dirty = await gitReadiness(local, SIGNAL);
	assert.equal(dirty.ready, false);
	assert.equal(dirty.state, 'uncommitted');
	assert.equal(dirty.summary, '1 uncommitted change');
	assert.equal(dirty.reason, 'Working tree has 1 uncommitted change.');
	assert.match(dirty.suggestion, /Commit or stash/);
	await git(local, 'checkout', '--', 'package.json');
	await writeFile(join(local, 'local.txt'), 'local\n');
	await commit(local, 'local update');
	const ahead = await gitReadiness(local, SIGNAL);
	assert.equal(ahead.ready, false);
	assert.equal(ahead.state, 'ahead');
	assert.equal(ahead.ahead, 1);
	assert.equal(ahead.behind, 0);
	assert.equal(ahead.summary, '1 unpushed commit');
	assert.match(ahead.reason, /1 unpushed commit relative to origin\/main/);
	assert.match(ahead.suggestion, /Push or reconcile/);
	await git(local, 'push');
	assert.equal((await gitReadiness(local, SIGNAL)).ready, true);
});

test('git readiness detects commits behind and divergence from the upstream branch', async (context) => {
	const {local, remote} = await fixture(context);
	const other = join(local, '..', 'other');
	await git(local, 'clone', remote, other);
	await git(other, 'config', 'user.name', 'Fixture');
	await git(other, 'config', 'user.email', 'fixture@example.com');
	await writeFile(join(other, 'remote.txt'), 'remote\n');
	await commit(other, 'remote change');
	await git(other, 'push');
	await git(local, 'fetch');
	const behind = await gitReadiness(local, SIGNAL);
	assert.equal(behind.ready, false);
	assert.equal(behind.state, 'behind');
	assert.equal(behind.ahead, 0);
	assert.equal(behind.behind, 1);
	assert.equal(behind.summary, '1 commit behind origin/main');
	assert.match(behind.reason, /1 commit behind origin\/main/);
	assert.match(behind.suggestion, /Pull or reconcile/);
	await writeFile(join(local, 'local.txt'), 'local\n');
	await commit(local, 'local change');
	const diverged = await gitReadiness(local, SIGNAL);
	assert.equal(diverged.ready, false);
	assert.equal(diverged.state, 'diverged');
	assert.equal(diverged.ahead, 1);
	assert.equal(diverged.behind, 1);
	assert.equal(diverged.summary, '1 ahead, 1 behind origin/main');
	assert.match(diverged.reason, /has diverged from origin\/main/);
});

test('git readiness identifies detached HEAD, missing upstream, and non-Git directories', async (context) => {
	const {local} = await fixture(context);
	await git(local, 'checkout', '--detach', 'HEAD');
	const detached = await gitReadiness(local, SIGNAL);
	assert.equal(detached.ready, false);
	assert.equal(detached.state, 'detached');
	assert.equal(detached.summary, 'Detached HEAD');
	assert.match(detached.suggestion, /Check out a branch/);

	await git(local, 'checkout', 'main');
	await git(local, 'checkout', '-b', 'feature');
	const noUpstream = await gitReadiness(local, SIGNAL);
	assert.equal(noUpstream.ready, false);
	assert.equal(noUpstream.state, 'no-upstream');
	assert.equal(noUpstream.branch, 'feature');
	assert.equal(noUpstream.summary, 'Branch feature has no upstream');
	assert.match(noUpstream.suggestion, /Set an upstream branch/);

	const plain = await temporary(context);
	await mkdir(join(plain, 'directory'));
	const notGit = await gitReadiness(join(plain, 'directory'), SIGNAL);
	assert.equal(notGit.ready, false);
	assert.equal(notGit.state, 'not-git');
	assert.equal(notGit.summary, 'Not a Git working copy');
	assert.match(notGit.reason, /Expected a Git working copy/);
});
