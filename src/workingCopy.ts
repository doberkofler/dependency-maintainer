import {randomUUID} from 'node:crypto';
import {mkdir, rename, rm, stat} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';

import {runCommand} from './command.js';
import {type FleetConfig, checkoutDirectory} from './fleetConfig.js';
import {type Repository} from './github.js';

export type WorkingCopyKind = 'configured' | 'discovered' | 'managed';

export type WorkingCopy = {
	readonly kind: WorkingCopyKind;
	readonly path: string;
	readonly ready: boolean;
};

const CHECKOUT_TIMEOUT_MS = 10 * 60_000;

async function directoryExists(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isDirectory();
	} catch {
		return false;
	}
}

async function isGitCheckout(path: string): Promise<boolean> {
	if (!(await directoryExists(path))) {
		return false;
	}
	try {
		await stat(join(path, '.git'));
		return true;
	} catch {
		return false;
	}
}

function canonicalRemote(value: string): string | null {
	const trimmed = value.trim();
	if (trimmed === '') {
		return null;
	}
	const scp = trimmed.includes('://') ? null : /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/u.exec(trimmed);
	const candidate = scp?.[1] !== undefined && scp[2] !== undefined ? `ssh://${scp[1]}/${scp[2]}` : trimmed;
	try {
		const url = new URL(candidate);
		const path = decodeURIComponent(url.pathname)
			.replace(/^\/+|\/+$/gu, '')
			.replace(/\.git$/iu, '');
		if (path === '') {
			return null;
		}
		return `${url.hostname.toLowerCase()}/${path.toLowerCase()}`;
	} catch {
		return resolve(trimmed).replace(/\.git$/iu, '');
	}
}

async function remoteMatches(path: string, repository: Repository, signal: AbortSignal): Promise<boolean> {
	try {
		const output = await runCommand(['git', '-C', path, 'remote', 'get-url', 'origin'], {cwd: path, signal});
		const remote = canonicalRemote(output);
		if (remote === null) {
			return false;
		}
		const expected = [repository.cloneUrl, repository.url].map(canonicalRemote).filter((value): value is string => value !== null);
		return expected.includes(remote);
	} catch {
		signal.throwIfAborted();
		return false;
	}
}

function safePathSegment(value: string, label: string): string {
	if (value === '.' || value === '..' || !/^[A-Za-z0-9._-]+$/u.test(value)) {
		throw new Error(`Invalid ${label} for a managed working copy path: ${value}.`);
	}
	return value;
}

/** Returns the persistent working-copy path owned by dependency-maintainer. */
export function managedWorkingCopyPath(root: string, repository: Repository): string {
	const segments = repository.fullName.split('/');
	const owner = segments[0];
	const name = segments[1];
	if (segments.length !== 2 || owner === undefined || name === undefined) {
		throw new Error(`Unexpected repository name: ${repository.fullName}.`);
	}
	return resolve(root, '.dependency-maintainer', 'workspaces', safePathSegment(owner, 'owner'), safePathSegment(name, 'repository'));
}

/**
 * Resolves the working copy for a repository.
 *
 * Explicit `localPaths` entries win. Otherwise a sibling directory with a
 * matching Git remote is discovered. When no checkout is found, the returned
 * path is the managed location created on demand before an update.
 */
export async function resolveWorkingCopy(
	root: string,
	config: FleetConfig,
	repository: Repository,
	signal: AbortSignal,
): Promise<WorkingCopy> {
	const configured = config.localPaths[repository.name];
	if (configured !== undefined) {
		const path = checkoutDirectory(root, configured);
		return {kind: 'configured', path, ready: await directoryExists(path)};
	}
	const sibling = resolve(root, '..', repository.name);
	if ((await isGitCheckout(sibling)) && (await remoteMatches(sibling, repository, signal))) {
		return {kind: 'discovered', path: sibling, ready: true};
	}
	const path = managedWorkingCopyPath(root, repository);
	return {kind: 'managed', path, ready: await isGitCheckout(path)};
}

export type EnsureWorkingCopyOptions = {
	readonly root: string;
	readonly config: FleetConfig;
	readonly repository: Repository;
	readonly token: string;
	readonly signal: AbortSignal;
};

/**
 * Returns an existing working copy or clones the managed checkout on demand.
 *
 * Existing checkouts are never reset, cleaned, or pulled. Managed checkouts are
 * cloned through a staging directory so an interrupted clone is not exposed as
 * a valid working copy.
 */
export async function ensureWorkingCopy(options: EnsureWorkingCopyOptions): Promise<WorkingCopy> {
	const workingCopy = await resolveWorkingCopy(options.root, options.config, options.repository, options.signal);
	if (workingCopy.ready) {
		return workingCopy;
	}
	if (workingCopy.kind !== 'managed') {
		throw new Error(`Local working copy is unavailable: ${workingCopy.path}.`);
	}
	if (await directoryExists(workingCopy.path)) {
		throw new Error(`Managed working copy path exists but is not a Git checkout: ${workingCopy.path}.`);
	}
	await mkdir(dirname(workingCopy.path), {recursive: true});
	const staging = `${workingCopy.path}.staging-${process.pid}-${randomUUID()}`;
	const authorization =
		options.token.length > 0 && options.repository.cloneUrl.startsWith('https://')
			? ['-c', `http.extraheader=Authorization: Basic ${Buffer.from(`x-access-token:${options.token}`).toString('base64')}`]
			: [];
	try {
		await runCommand(
			[
				'git',
				...authorization,
				'clone',
				'--single-branch',
				'--branch',
				options.repository.defaultBranch,
				options.repository.cloneUrl,
				staging,
			],
			{cwd: dirname(workingCopy.path), signal: options.signal, timeoutMs: CHECKOUT_TIMEOUT_MS},
		);
		await rename(staging, workingCopy.path);
	} finally {
		await rm(staging, {recursive: true, force: true});
	}
	return {kind: 'managed', path: workingCopy.path, ready: true};
}
