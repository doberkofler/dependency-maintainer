import {mkdir, mkdtemp, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';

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
 * Runs an action against a disposable clone of the repository default branch.
 *
 * The temporary directory is removed on success, failure, and cancellation.
 * Legacy persistent cache directories for the same repository are discarded.
 */
export async function withTemporaryCheckout<T>(
	options: {
		readonly repository: Repository;
		readonly parent: string;
		readonly token: string;
		readonly signal: AbortSignal;
	},
	action: (checkout: Checkout) => Promise<T>,
): Promise<T> {
	const {repository, parent, token, signal} = options;
	const git = authorization(repository, token);
	await mkdir(parent, {recursive: true});
	const legacy = join(parent, repository.name);
	if (await exists(join(legacy, '.git'))) {
		await rm(legacy, {recursive: true, force: true});
	}
	const prefix = `${repository.name.replaceAll(/[^A-Za-z0-9._-]/gu, '_')}-`;
	const directory = await mkdtemp(join(parent, prefix));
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
				directory,
			],
			{cwd: parent, signal, timeoutMs: CHECKOUT_TIMEOUT_MS},
		);
		const commit = (await runCommand(['git', '-C', directory, 'rev-parse', 'HEAD'], {cwd: directory, signal})).trim();
		if (!/^[\da-f]{40}$/u.test(commit)) {
			throw new Error(`Unexpected commit for ${repository.fullName}: ${commit}`);
		}
		return await action({directory, commit});
	} finally {
		await rm(directory, {recursive: true, force: true});
	}
}
