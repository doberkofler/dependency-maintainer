import {randomUUID} from 'node:crypto';
import {mkdir, readdir, rename, rm, stat} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';

import {authorization as gitAuthorization} from './checkout.js';
import {runCommand} from './command.js';
import {type FleetConfig, checkoutDirectory} from './fleetConfig.js';
import {type Repository} from './github.js';

export type WorkingCopyKind = 'configured' | 'discovered' | 'managed' | 'duplicate';

export type WorkingCopy = {
	readonly kind: WorkingCopyKind;
	readonly path: string;
	readonly ready: boolean;
	readonly candidates?: readonly string[];
};

export type WorkingCopyDiscovery = {
	readonly repositories: ReadonlyMap<string, readonly string[]>;
};

export type ManagedWorkingCopyCleanup = 'missing' | 'removed' | 'dirty' | 'unpushed' | 'unverifiable';

const CHECKOUT_TIMEOUT_MS = 10 * 60_000;
const REMOTE_TIMEOUT_MS = 30_000;
const SKIPPED_DIRECTORY_NAMES = new Set(['.dependency-maintainer', 'build', 'coverage', 'dist', 'node_modules', 'out', 'target', 'vendor']);

function skippedDiscoveryDirectory(name: string): boolean {
	const normalized = name.toLowerCase();
	if (name.startsWith('.') || SKIPPED_DIRECTORY_NAMES.has(normalized)) {
		return true;
	}
	return (process.platform === 'darwin' && normalized === 'library') || (process.platform === 'win32' && normalized === 'appdata');
}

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

async function originRemote(path: string, signal: AbortSignal): Promise<string | null> {
	try {
		const output = await runCommand(['git', '-C', path, 'remote', 'get-url', 'origin'], {
			cwd: path,
			signal,
			timeoutMs: REMOTE_TIMEOUT_MS,
		});
		return canonicalRemote(output);
	} catch {
		signal.throwIfAborted();
		return null;
	}
}

async function scanDiscoveryDirectory(
	directory: string,
	repositories: Map<string, string[]>,
	visited: Set<string>,
	signal: AbortSignal,
): Promise<void> {
	signal.throwIfAborted();
	const absolute = resolve(directory);
	if (visited.has(absolute)) {
		return;
	}
	visited.add(absolute);
	let entries;
	try {
		entries = await readdir(absolute, {withFileTypes: true});
	} catch {
		signal.throwIfAborted();
		return;
	}
	entries.sort((left, right) => left.name.localeCompare(right.name, 'en'));
	if (entries.some((entry) => entry.name === '.git')) {
		const remote = await originRemote(absolute, signal);
		if (remote !== null) {
			const paths = repositories.get(remote);
			if (paths === undefined) {
				repositories.set(remote, [absolute]);
			} else if (!paths.includes(absolute)) {
				paths.push(absolute);
			}
		}
		return;
	}
	for (const entry of entries) {
		if (!entry.isDirectory() || skippedDiscoveryDirectory(entry.name)) {
			continue;
		}
		await scanDiscoveryDirectory(join(absolute, entry.name), repositories, visited, signal);
	}
}

/**
 * Indexes Git checkouts under the configured discovery roots by canonical origin remote.
 *
 * Roots expand a leading `~` and otherwise resolve relative to the fleet root. Hidden
 * directories, dependency and build output directories, platform data directories,
 * symlinks, and inaccessible directories are skipped.
 */
export async function discoverWorkingCopies(root: string, config: FleetConfig, signal: AbortSignal): Promise<WorkingCopyDiscovery> {
	const repositories = new Map<string, string[]>();
	const visited = new Set<string>();
	for (const configured of config.discoveryRoots) {
		await scanDiscoveryDirectory(checkoutDirectory(root, configured), repositories, visited, signal);
	}
	return {repositories};
}

function discoveredPaths(discovery: WorkingCopyDiscovery, repository: Repository): readonly string[] {
	const paths = new Set<string>();
	for (const value of [repository.cloneUrl, repository.url]) {
		const canonical = canonicalRemote(value);
		if (canonical !== null) {
			for (const path of discovery.repositories.get(canonical) ?? []) {
				paths.add(path);
			}
		}
	}
	return [...paths].sort((left, right) => left.localeCompare(right, 'en'));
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
 * Explicit `localPaths` entries win. Otherwise a Git checkout whose origin
 * remote matches is discovered under `discoveryRoots`. When no checkout is
 * found, the returned path is the managed location created on demand before an
 * update.
 */
export async function resolveWorkingCopy(
	root: string,
	config: FleetConfig,
	repository: Repository,
	signal: AbortSignal,
	discovery?: WorkingCopyDiscovery,
): Promise<WorkingCopy> {
	const configured = config.localPaths[repository.name];
	if (configured !== undefined) {
		const path = checkoutDirectory(root, configured);
		return {kind: 'configured', path, ready: await directoryExists(path)};
	}
	const index = discovery ?? (await discoverWorkingCopies(root, config, signal));
	const paths = discoveredPaths(index, repository);
	if (paths.length === 1) {
		const [path] = paths;
		return {kind: 'discovered', path: path ?? '', ready: true};
	}
	if (paths.length > 1) {
		return {kind: 'duplicate', path: paths[0] ?? '', ready: false, candidates: paths};
	}
	const managed = managedWorkingCopyPath(root, repository);
	return {kind: 'managed', path: managed, ready: await isGitCheckout(managed)};
}

async function remoteBranchHead(options: {
	readonly repository: Repository;
	readonly token: string;
	readonly cwd: string;
	readonly signal: AbortSignal;
}): Promise<string | null> {
	const reference = `refs/heads/${options.repository.defaultBranch}`;
	const output = await runCommand(
		['git', ...gitAuthorization(options.repository, options.token), 'ls-remote', options.repository.cloneUrl, reference],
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
 * Removes the managed update workspace only when it can no longer contain unique work.
 *
 * Dirty worktrees and commits not reachable from the remote default branch are retained.
 * If the remote state cannot be verified, the workspace is retained as well.
 */
export async function cleanupManagedWorkingCopy(options: {
	readonly root: string;
	readonly config: FleetConfig;
	readonly repository: Repository;
	readonly token: string;
	readonly signal: AbortSignal;
}): Promise<ManagedWorkingCopyCleanup> {
	const path = managedWorkingCopyPath(options.root, options.repository);
	if (!(await directoryExists(path))) {
		return 'missing';
	}
	if (!(await isGitCheckout(path))) {
		return 'unverifiable';
	}
	const signal = options.signal;
	let status: string;
	let head: string;
	try {
		status = await runCommand(['git', '-C', path, 'status', '--porcelain', '--untracked-files=normal'], {cwd: path, signal});
		head = (await runCommand(['git', '-C', path, 'rev-parse', 'HEAD'], {cwd: path, signal})).trim();
	} catch {
		signal.throwIfAborted();
		return 'unverifiable';
	}
	if (status.trim().length > 0) {
		return 'dirty';
	}
	if (!/^[\da-f]{40}$/u.test(head)) {
		return 'unverifiable';
	}
	let remote: string | null;
	try {
		remote = await remoteBranchHead({repository: options.repository, token: options.token, cwd: path, signal});
	} catch {
		signal.throwIfAborted();
		return 'unverifiable';
	}
	if (remote === null) {
		return 'unverifiable';
	}
	try {
		let remoteReference = 'HEAD';
		if (head !== remote) {
			await runCommand(
				[
					'git',
					'-C',
					path,
					...gitAuthorization(options.repository, options.token),
					'fetch',
					'--no-tags',
					'--quiet',
					options.repository.cloneUrl,
					`refs/heads/${options.repository.defaultBranch}`,
				],
				{cwd: path, signal, timeoutMs: REMOTE_TIMEOUT_MS},
			);
			remoteReference = 'FETCH_HEAD';
		}
		const unique = (
			await runCommand(['git', '-C', path, 'rev-list', '--count', '--all', '--not', remoteReference], {cwd: path, signal})
		).trim();
		if (!/^\d+$/u.test(unique)) {
			return 'unverifiable';
		}
		if (Number(unique) > 0) {
			return 'unpushed';
		}
	} catch {
		signal.throwIfAborted();
		return 'unverifiable';
	}
	try {
		await rm(path, {recursive: true, force: true});
	} catch {
		signal.throwIfAborted();
		return 'unverifiable';
	}
	return 'removed';
}

export type EnsureWorkingCopyOptions = {
	readonly root: string;
	readonly config: FleetConfig;
	readonly repository: Repository;
	readonly token: string;
	readonly signal: AbortSignal;
	readonly discovery?: WorkingCopyDiscovery;
};

/**
 * Returns an existing working copy or clones the managed checkout on demand.
 *
 * Existing checkouts are never reset, cleaned, or pulled. Managed checkouts are
 * cloned through a staging directory so an interrupted clone is not exposed as
 * a valid working copy.
 */
export async function ensureWorkingCopy(options: EnsureWorkingCopyOptions): Promise<WorkingCopy> {
	let workingCopy = await resolveWorkingCopy(options.root, options.config, options.repository, options.signal, options.discovery);
	if (workingCopy.kind === 'managed' && !workingCopy.ready && options.discovery !== undefined) {
		workingCopy = await resolveWorkingCopy(options.root, options.config, options.repository, options.signal);
	}
	if (workingCopy.kind === 'duplicate') {
		throw new Error(
			`Duplicate local working copies found: ${(workingCopy.candidates ?? [workingCopy.path]).join(', ')}. Keep one checkout or configure localPaths.`,
		);
	}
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
