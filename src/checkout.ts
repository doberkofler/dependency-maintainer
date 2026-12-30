import {mkdir, rename, rm, stat} from 'node:fs/promises';
import {dirname, join} from 'node:path';

import {runCommand} from './command.js';
import {type Repository} from './github.js';

const CHECKOUT_TIMEOUT_MS = 10 * 60_000;

export type Checkout = {readonly directory: string; readonly commit: string};

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

/** Adds in-memory HTTP authorization for private HTTPS Git operations. */
export function authorization(repository: Repository, token: string): string[] {
	if (token.length === 0 || !repository.cloneUrl.startsWith('https://')) {
		return [];
	}
	const credentials = Buffer.from(`x-access-token:${token}`).toString('base64');
	return ['-c', `http.extraheader=Authorization: Basic ${credentials}`];
}

/**
 * Clones or refreshes a repository in the checkout cache.
 *
 * Only the checkout directory is modified. Untracked files from earlier scans,
 * including installed dependencies, are removed so every run inspects the
 * committed state.
 */
export async function syncCheckout(options: {
	readonly repository: Repository;
	readonly directory: string;
	readonly token: string;
	readonly signal: AbortSignal;
}): Promise<Checkout> {
	const {repository, directory, token, signal} = options;
	const git = authorization(repository, token);
	await mkdir(dirname(directory), {recursive: true});
	if (await exists(join(directory, '.git'))) {
		// A different owner can have a repository with the same cache name.
		await runCommand(
			['git', '-C', directory, ...git, 'fetch', '--depth', '1', '--no-tags', repository.cloneUrl, repository.defaultBranch],
			{
				cwd: directory,
				signal,
				timeoutMs: CHECKOUT_TIMEOUT_MS,
			},
		);
		await runCommand(['git', '-C', directory, 'reset', '--hard', '--quiet', 'FETCH_HEAD'], {cwd: directory, signal});
		await runCommand(['git', '-C', directory, 'clean', '-fdxq'], {cwd: directory, signal});
	} else {
		await rm(directory, {recursive: true, force: true});
		const staging = `${directory}.staging-${process.pid}`;
		await rm(staging, {recursive: true, force: true});
		try {
			await runCommand(
				[
					'git',
					...git,
					'clone',
					'--depth',
					'1',
					'--no-tags',
					'--single-branch',
					'--branch',
					repository.defaultBranch,
					repository.cloneUrl,
					staging,
				],
				{cwd: dirname(directory), signal, timeoutMs: CHECKOUT_TIMEOUT_MS},
			);
			await rename(staging, directory);
		} finally {
			await rm(staging, {recursive: true, force: true});
		}
	}
	const commit = (await runCommand(['git', '-C', directory, 'rev-parse', 'HEAD'], {cwd: directory, signal})).trim();
	if (!/^[\da-f]{40}$/u.test(commit)) {
		throw new Error(`Unexpected commit for ${repository.fullName}: ${commit}`);
	}
	return {directory, commit};
}
