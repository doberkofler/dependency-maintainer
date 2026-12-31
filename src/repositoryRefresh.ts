import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

import {authorization} from './checkout.js';
import {runCommand} from './command.js';
import {errorMessage, repositoryConfigFilename, type Config} from './config.js';
import {type Repository} from './github.js';
import {discover, portablePath} from './project.js';
import {type WorkingCopy} from './workingCopy.js';

export type RepositoryRefreshProbeOptions = {
	readonly root: string;
	readonly checkout: string;
	readonly repository: Repository;
	readonly workingCopy: WorkingCopy;
	readonly config: Config;
	readonly token: string;
	readonly signal: AbortSignal;
	readonly defaultMinimumReleaseAge?: number;
	readonly checkRemote: boolean;
	readonly scannedCommit: string | null;
};

export type RepositoryRefreshProbe = {
	/** Fingerprint of the scan inputs, or null when the source is unavailable. */
	readonly fingerprint: string | null;
	/** True when the remote branch has work that the cached checkout has not scanned. */
	readonly remoteChanged: boolean;
	readonly reason: string | null;
};

const lockfileNames = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml'] as const;
const REMOTE_TIMEOUT_MS = 60_000;

function canonical(value: unknown): string {
	if (value === null || typeof value !== 'object') {
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		return `[${value.map(canonical).join(',')}]`;
	}
	const entries = Object.entries(value as Record<string, unknown>)
		.filter(([, entry]) => entry !== undefined)
		.sort(([left], [right]) => left.localeCompare(right, 'en'));
	return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
}

function scanConfigFingerprint(config: Config, defaultMinimumReleaseAge: number | undefined): string {
	return createHash('sha256')
		.update(canonical({config, defaultMinimumReleaseAge: defaultMinimumReleaseAge ?? null}))
		.digest('hex');
}

function remoteRevisionFingerprint(config: Config, defaultMinimumReleaseAge: number | undefined, commit: string): string {
	return createHash('sha256')
		.update('remote\0')
		.update(scanConfigFingerprint(config, defaultMinimumReleaseAge))
		.update('\ncommit\0')
		.update(commit)
		.digest('hex');
}

async function gitHead(directory: string, signal: AbortSignal): Promise<string | null> {
	try {
		const output = await runCommand(['git', '-C', directory, 'rev-parse', 'HEAD'], {cwd: directory, signal});
		const head = output.trim();
		return /^[\da-f]{40}$/u.test(head) ? head : null;
	} catch {
		signal.throwIfAborted();
		return null;
	}
}

async function remoteHead(options: {
	readonly repository: Repository;
	readonly token: string;
	readonly cwd: string;
	readonly signal: AbortSignal;
}): Promise<string | null> {
	const reference = `refs/heads/${options.repository.defaultBranch}`;
	const output = await runCommand(
		['git', ...authorization(options.repository, options.token), 'ls-remote', options.repository.cloneUrl, reference],
		{cwd: options.cwd, signal: options.signal, timeoutMs: REMOTE_TIMEOUT_MS},
	);
	for (const line of output.split('\n')) {
		const [commit, ref] = line.split('\t');
		if (commit !== undefined && ref === reference && /^[\da-f]{40}$/u.test(commit)) {
			return commit;
		}
	}
	return null;
}

/**
 * Builds a deterministic fingerprint of the files that influence a dependency scan.
 *
 * The Git commit catches committed changes, while the dependency files also catch
 * uncommitted manifest, lockfile, workspace, and package-manager configuration edits.
 */
export async function checkoutFingerprint(
	directory: string,
	config: Config,
	signal: AbortSignal,
	defaultMinimumReleaseAge?: number,
): Promise<string> {
	const hash = createHash('sha256');
	hash.update('config\0');
	hash.update(scanConfigFingerprint(config, defaultMinimumReleaseAge));
	hash.update('\nhead\0');
	hash.update((await gitHead(directory, signal)) ?? 'no-git');
	const files = new Set<string>();
	const add = (base: string, name: string): void => {
		files.add(portablePath(directory, join(directory, base === '.' ? '' : base, name)));
	};
	let inventory: Awaited<ReturnType<typeof discover>> | null = null;
	try {
		inventory = await discover(directory, config);
	} catch (error) {
		signal.throwIfAborted();
		hash.update('\ndiscovery-error\0');
		hash.update(errorMessage(error));
	}
	if (inventory !== null) {
		const problems = [...inventory.problems].sort(
			(left, right) => left.project.localeCompare(right.project, 'en') || left.message.localeCompare(right.message, 'en'),
		);
		hash.update('\nproblems\0');
		hash.update(JSON.stringify(problems));
		add('.', '.npmrc');
		add('.', repositoryConfigFilename);
		const scopes = new Set<string>();
		for (const project of inventory.projects) {
			add(project.path, 'package.json');
			add(project.path, '.npmrc');
			const scope = project.scope.path;
			if (scopes.has(scope)) {
				continue;
			}
			scopes.add(scope);
			add(scope, '.npmrc');
			add(scope, 'pnpm-workspace.yaml');
			for (const lockfile of lockfileNames) {
				add(scope, lockfile);
			}
		}
	}
	for (const path of [...files].sort((left, right) => left.localeCompare(right, 'en'))) {
		hash.update('\nfile\0');
		hash.update(path);
		hash.update('\0');
		try {
			const content = await readFile(join(directory, path));
			hash.update(`present:${content.length}\0`);
			hash.update(content);
		} catch (error) {
			signal.throwIfAborted();
			hash.update('missing\0');
			hash.update(errorMessage(error));
		}
	}
	return hash.digest('hex');
}

/**
 * Inspects whether a repository needs another dependency scan.
 *
 * Local working copies are fingerprinted directly. Repositories scanned from a
 * temporary clone compare the scanned remote commit and scan configuration with
 * the remote default branch, so no persistent checkout is required.
 */
export async function repositoryRefreshState(options: RepositoryRefreshProbeOptions): Promise<RepositoryRefreshProbe> {
	if (options.workingCopy.ready) {
		return {
			fingerprint: await checkoutFingerprint(options.workingCopy.path, options.config, options.signal, options.defaultMinimumReleaseAge),
			remoteChanged: false,
			reason: null,
		};
	}
	if (options.workingCopy.kind !== 'managed') {
		return {fingerprint: null, remoteChanged: true, reason: 'working copy is unavailable'};
	}
	if (options.scannedCommit === null) {
		return {fingerprint: null, remoteChanged: true, reason: 'repository has not been scanned'};
	}
	const fingerprint = remoteRevisionFingerprint(options.config, options.defaultMinimumReleaseAge, options.scannedCommit);
	if (!options.checkRemote) {
		return {fingerprint, remoteChanged: false, reason: null};
	}
	try {
		const remote = await remoteHead({
			repository: options.repository,
			token: options.token,
			cwd: options.root,
			signal: options.signal,
		});
		if (remote === null) {
			return {fingerprint, remoteChanged: true, reason: 'remote branch has no commit'};
		}
		if (remote !== options.scannedCommit) {
			return {fingerprint, remoteChanged: true, reason: 'remote branch changed'};
		}
		return {fingerprint, remoteChanged: false, reason: null};
	} catch (error) {
		options.signal.throwIfAborted();
		return {fingerprint, remoteChanged: true, reason: `could not check remote branch: ${errorMessage(error)}`};
	}
}
