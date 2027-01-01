import {lstat, mkdir, readFile, realpath, rm, rmdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

import {applyEdits, findNodeAtLocation, parseTree, type Edit} from 'jsonc-parser';
import {parseDocument} from 'yaml';

import {CommandError, runCommand} from './command.js';
import {errorMessage, isMissing} from './config.js';
import {gitReadiness} from './gitReadiness.js';
import {readLock, type Lock} from './lockfile.js';
import {catalogReference, portablePath, sections, type Project, type Scope} from './project.js';
import {type Update} from './scan.js';

export type UpdateFailureStage = 'git' | 'installation' | 'verification' | 'commit' | 'push';

export type UpdateFailureOptions = {
	readonly stage: UpdateFailureStage;
	readonly failedCommand: string | null;
	readonly exitCode: number | null;
	readonly output: string;
	readonly outputTruncated: boolean;
};

/** Carries the failing update stage and command details for local diagnostics. */
export class UpdateFailureError extends Error {
	readonly stage: UpdateFailureStage;
	readonly failedCommand: string | null;
	readonly exitCode: number | null;
	readonly output: string;
	readonly outputTruncated: boolean;

	constructor(message: string, options: UpdateFailureOptions, cause?: unknown) {
		super(message, cause === undefined ? undefined : {cause});
		this.name = 'UpdateFailureError';
		this.stage = options.stage;
		this.failedCommand = options.failedCommand;
		this.exitCode = options.exitCode;
		this.output = options.output;
		this.outputTruncated = options.outputTruncated;
	}
}

type Planned = {readonly project: Project; readonly update: Update};
type OutputCallback = (line: string) => void;
type CommandOptions = {readonly cwd: string; readonly signal: AbortSignal; readonly timeoutMs?: number; readonly stage: UpdateFailureStage};
type Snapshot = {readonly bytes: Buffer; readonly mode: number};
type Change = {readonly path: string; readonly original: Snapshot; readonly updated: Snapshot};
const COMMAND_TIMEOUT_MS = 15 * 60_000;
const COMMIT_MESSAGE = 'chore(deps): update dependencies';

function failureFor(stage: UpdateFailureStage, command: string | null, error: unknown): UpdateFailureError {
	if (error instanceof UpdateFailureError) {
		return error;
	}
	if (error instanceof CommandError) {
		return new UpdateFailureError(
			error.message,
			{
				stage,
				failedCommand: error.command,
				exitCode: error.exitCode,
				output: error.output,
				outputTruncated: error.outputTruncated,
			},
			error,
		);
	}
	const message = errorMessage(error);
	return new UpdateFailureError(
		message,
		{
			stage,
			failedCommand: command,
			exitCode: null,
			output: '',
			outputTruncated: false,
		},
		error,
	);
}

async function withStage<T>(stage: UpdateFailureStage, command: string | null, action: () => Promise<T>): Promise<T> {
	try {
		return await action();
	} catch (error) {
		throw failureFor(stage, command, error);
	}
}

async function run(command: readonly [string, ...string[]], options: CommandOptions, onOutput?: OutputCallback): Promise<void> {
	onOutput?.(`$ ${command.join(' ')}`);
	await withStage(options.stage, command.join(' '), () =>
		runCommand(command, {
			cwd: options.cwd,
			signal: options.signal,
			...(options.timeoutMs === undefined ? {} : {timeoutMs: options.timeoutMs}),
			...(onOutput === undefined ? {} : {onOutput}),
		}),
	);
}

async function git(
	root: string,
	args: readonly string[],
	signal: AbortSignal,
	stage: UpdateFailureStage,
	onOutput?: OutputCallback,
	gitConfig: readonly string[] = [],
): Promise<string> {
	onOutput?.(`$ git ${args.join(' ')}`);
	const command: [string, ...string[]] = ['git', ...gitConfig, ...args];
	return await withStage(stage, command.join(' '), () =>
		runCommand(command, {
			cwd: root,
			signal,
			timeoutMs: COMMAND_TIMEOUT_MS,
			...(onOutput === undefined ? {} : {onOutput}),
		}),
	);
}

async function snapshot(path: string): Promise<Snapshot | null> {
	try {
		const info = await lstat(path);
		if (!info.isFile() || (await realpath(path)) !== path) {
			throw new Error(`Not a regular file at its expected location: ${path}`);
		}
		return {bytes: await readFile(path), mode: info.mode & 0o777};
	} catch (error) {
		if (isMissing(error)) {
			return null;
		}
		throw error;
	}
}

function sameSnapshot(left: Snapshot | null, right: Snapshot | null): boolean {
	return left !== null && right !== null && left.mode === right.mode && left.bytes.equals(right.bytes);
}

async function ensureSnapshot(path: string, expected: Snapshot | null): Promise<void> {
	const current = await snapshot(path);
	if (current === null && expected === null) {
		return;
	}
	if (!sameSnapshot(current, expected)) {
		throw new Error(`File changed during the update: ${path}`);
	}
}

function groupUpdates(projects: readonly Project[], updates: readonly Update[]): Map<Scope, Planned[]> {
	const byPath = new Map(projects.map((project) => [project.path, project]));
	const groups = new Map<Scope, Planned[]>();
	for (const update of updates) {
		const project = byPath.get(update.project);
		if (!project) {
			throw new Error(`Project disappeared: ${update.project}`);
		}
		const group = groups.get(project.scope) ?? [];
		group.push({project, update});
		groups.set(project.scope, group);
	}
	return groups;
}

function trackedPaths(projects: readonly Project[], groups: ReadonlyMap<Scope, Planned[]>): Set<string> {
	const files = new Set<string>();
	for (const project of projects) {
		if (groups.has(project.scope)) {
			for (const name of ['package.json', '.npmrc', '.pnpmfile.cjs']) {
				files.add(join(project.path, name));
			}
		}
	}
	for (const scope of groups.keys()) {
		for (const name of ['pnpm-workspace.yaml', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml']) {
			files.add(join(scope.path, name));
		}
	}
	return files;
}

function checkVersions(scope: Scope, lock: Lock, planned: readonly Planned[], phase: 'original' | 'updated'): void {
	for (const {project, update} of planned) {
		const locked = lock(portablePath(scope.directory, project.directory), update.section, update.package);
		const version = phase === 'original' ? update.current : update.target;
		const reference = catalogReference(project, update.section, update.package);
		const specifier = reference?.reference ?? (phase === 'original' ? update.declared : update.replacement);
		if (!locked || locked.version !== version || locked.specifier !== specifier) {
			throw new Error(
				`${project.path}: ${update.package} must resolve to ${version} with declaration ${specifier}; rerun check and review.`,
			);
		}
	}
}

function editManifest(text: string, file: string, updates: readonly Update[], exact: boolean): Buffer {
	const tree = parseTree(text);
	if (!tree) {
		throw new Error(`Could not read manifest: ${file}`);
	}
	const edits: Edit[] = [];
	for (const update of updates) {
		const node = findNodeAtLocation(tree, [update.section, update.package]);
		if (node?.type !== 'string' || (typeof node.value === 'string' ? node.value : undefined) !== update.declared) {
			throw new Error(`${update.id}: declaration changed during the update.`);
		}
		const next = exact ? update.target : update.replacement;
		if (update.declared !== next) {
			edits.push({offset: node.offset, length: node.length, content: JSON.stringify(next)});
		}
	}
	return Buffer.from(applyEdits(text, edits));
}

function editCatalog(text: string, file: string, planned: readonly Planned[], exact: boolean): Buffer {
	const document = parseDocument(text);
	const [error] = document.errors;
	if (error) {
		throw new Error(`Could not read workspace catalog: ${file}: ${error.message}`);
	}
	const seen = new Set<string>();
	for (const {project, update} of planned) {
		const reference = catalogReference(project, update.section, update.package);
		if (!reference) {
			throw new Error(`${update.id}: catalog reference disappeared during the update.`);
		}
		const path = reference.catalog === 'default' ? ['catalog', update.package] : ['catalogs', reference.catalog, update.package];
		const key = JSON.stringify(path);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		if (document.getIn(path) !== update.declared) {
			throw new Error(`${update.id}: declaration changed during the update.`);
		}
		document.setIn(path, exact ? update.target : update.replacement);
	}
	return Buffer.from(document.toString());
}

async function manifestChanges(
	root: string,
	planned: readonly Planned[],
): Promise<readonly {file: string; exact: Snapshot; final: Snapshot}[]> {
	const manifests = new Map<string, Update[]>();
	const catalogs = new Map<string, Planned[]>();
	for (const item of planned) {
		const {project, update} = item;
		const reference = catalogReference(project, update.section, update.package);
		if (reference) {
			const file = join(root, project.scope.path, 'pnpm-workspace.yaml');
			const catalogUpdates = catalogs.get(file) ?? [];
			catalogUpdates.push(item);
			catalogs.set(file, catalogUpdates);
		} else {
			const file = join(root, project.path, 'package.json');
			const updates = manifests.get(file) ?? [];
			updates.push(update);
			manifests.set(file, updates);
		}
	}
	const manifestUpdates = await Promise.all(
		[...manifests].map(async ([file, updates]) => {
			const original = await snapshot(file);
			if (!original) {
				throw new Error(`Could not read manifest: ${file}`);
			}
			const text = original.bytes.toString('utf8');
			return {
				file,
				exact: {...original, bytes: editManifest(text, file, updates, true)},
				final: {...original, bytes: editManifest(text, file, updates, false)},
			};
		}),
	);
	const catalogUpdates = await Promise.all(
		[...catalogs].map(async ([file, updates]) => {
			const original = await snapshot(file);
			if (!original) {
				throw new Error(`Could not read workspace catalog: ${file}`);
			}
			const text = original.bytes.toString('utf8');
			return {
				file,
				exact: {...original, bytes: editCatalog(text, file, updates, true)},
				final: {...original, bytes: editCatalog(text, file, updates, false)},
			};
		}),
	);
	return [...manifestUpdates, ...catalogUpdates];
}

function checkUnselected(before: Lock, after: Lock, projects: readonly Project[], planned: readonly Planned[]): void {
	const selected = new Set(planned.map(({update}) => update.id));
	const selectedCatalogs = new Set(
		planned.flatMap(({project, update}) => {
			const reference = catalogReference(project, update.section, update.package);
			return reference ? [`${project.scope.path}:${reference.catalog}:${update.package}`] : [];
		}),
	);
	for (const project of projects) {
		const member = portablePath(project.scope.directory, project.directory);
		const dependencies = sections
			.filter((section) => section !== 'peerDependencies')
			.flatMap((section) => Object.keys(project.manifest[section]).map((name) => ({section, name})));
		for (const {section, name} of dependencies) {
			const id = `${project.path}:${section}:${name}`;
			if (!selected.has(id)) {
				const reference = catalogReference(project, section, name);
				if (reference && selectedCatalogs.has(`${project.scope.path}:${reference.catalog}:${name}`)) {
					continue;
				}
				const previous = before(member, section, name);
				const next = after(member, section, name);
				if (previous?.version !== next?.version || previous?.specifier !== next?.specifier) {
					throw new Error(`Lockfile regeneration also changed unselected dependency ${id}.`);
				}
			}
		}
	}
}

async function updateGroup(
	root: string,
	scope: Scope,
	projects: readonly Project[],
	planned: readonly Planned[],
	signal: AbortSignal,
	onOutput?: OutputCallback,
): Promise<void> {
	if (!scope.verify) {
		throw new Error(`Verification is required for ${scope.path}.`);
	}
	const directory = join(root, scope.path);
	const options = {cwd: directory, signal, timeoutMs: COMMAND_TIMEOUT_MS, stage: 'installation' as const};
	const before = await readLock(scope, directory);
	checkVersions(scope, before, planned, 'original');

	const lockOnly: [string, ...string[]] =
		scope.manager === 'npm'
			? ['npm', 'install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--include=dev', '--include=optional']
			: ['pnpm', 'install', '--lockfile-only', '--ignore-scripts', '--no-frozen-lockfile'];
	const frozen: [string, ...string[]] =
		scope.manager === 'npm'
			? ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--include=dev', '--include=optional']
			: ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts', '--prod=false', '--optional'];
	if (scope.manager === 'pnpm' && !scope.workspace) {
		lockOnly.push('--ignore-workspace');
		frozen.push('--ignore-workspace');
	}

	// Resolve exact targets first. Restoring ranges must preserve the targets, even
	// when the original manifest needs no change and only the lockfile is refreshed.
	const manifests = await manifestChanges(root, planned);
	for (const {file, exact} of manifests) {
		await writeFile(file, exact.bytes);
	}
	await run(lockOnly, options, onOutput);
	for (const {file, exact, final} of manifests) {
		await ensureSnapshot(file, exact);
		if (!exact.bytes.equals(final.bytes)) {
			await writeFile(file, final.bytes);
		}
	}
	if (planned.some(({update}) => update.replacement !== update.target)) {
		await run(lockOnly, options, onOutput);
	}
	const after = await readLock(scope, directory);
	checkVersions(scope, after, planned, 'updated');
	checkUnselected(before, after, projects, planned);
	const lockPath = scope.lockfile && join(directory, scope.lockfile);
	const lockContents = lockPath ? await snapshot(lockPath) : null;
	await run(frozen, options, onOutput);
	for (const {file, final} of manifests) {
		await ensureSnapshot(file, final);
	}
	if (lockPath) {
		await ensureSnapshot(lockPath, lockContents);
	}
}

function editablePaths(groups: ReadonlyMap<Scope, Planned[]>): Set<string> {
	const paths = new Set<string>();
	for (const [scope, plans] of groups) {
		if (!scope.lockfile) {
			throw new Error(`No lockfile for ${scope.path}.`);
		}
		paths.add(join(scope.path, scope.lockfile));
		for (const {project, update} of plans) {
			if (catalogReference(project, update.section, update.package)) {
				paths.add(join(scope.path, 'pnpm-workspace.yaml'));
			} else {
				paths.add(join(project.path, 'package.json'));
			}
		}
	}
	return paths;
}

async function assertGitReady(
	root: string,
	signal: AbortSignal,
	onOutput?: OutputCallback,
	gitConfig: readonly string[] = [],
): Promise<void> {
	const readiness = await withStage('git', 'git readiness inspection', () =>
		gitReadiness(root, signal, {
			gitConfig,
			...(onOutput === undefined ? {} : {onOutput}),
		}),
	);
	if (readiness.ready) {
		return;
	}
	if (readiness.state === 'not-git') {
		throw new Error(`Cannot update ${root}: expected a Git working copy.`);
	}
	if (readiness.state === 'detached') {
		throw new Error(`Cannot update ${root}: detached HEAD cannot be pushed. Check out a branch first.`);
	}
	if (readiness.state === 'no-upstream') {
		throw new Error(`Cannot update ${root}: branch ${readiness.branch} has no upstream branch.`);
	}
	if (readiness.state === 'uncommitted') {
		throw new Error(`Cannot update ${root}: working tree has uncommitted changes. Commit or stash them first.`);
	}
	if (readiness.state === 'unavailable') {
		throw new Error(`Cannot update ${root}: ${[readiness.reason, readiness.suggestion].filter(Boolean).join(' ')}`);
	}
	throw new Error(
		`Cannot update ${root}: branch ${readiness.branch} is not synchronized with ${readiness.upstream}. ${readiness.reason} Push or reconcile it first.`,
	);
}

async function assertOnlyExpectedChanges(
	root: string,
	changes: readonly Change[],
	signal: AbortSignal,
	onOutput?: OutputCallback,
): Promise<void> {
	const prefix = (await git(root, ['rev-parse', '--show-prefix'], signal, 'verification', onOutput)).trim();
	const expected = new Set(changes.map(({path}) => `${prefix}${path.replaceAll('\\', '/')}`));
	const diff = await git(root, ['diff', 'HEAD', '--name-only', '-z'], signal, 'verification', onOutput);
	const actual = new Set(diff.split('\0').filter((path) => path.length > 0));
	const unexpected = [...actual].filter((path) => !expected.has(path));
	if (unexpected.length > 0) {
		throw new Error(`Verification changed files outside the selected dependency inputs: ${unexpected.join(', ')}`);
	}
	const missing = [...expected].filter((path) => !actual.has(path));
	if (missing.length > 0) {
		throw new Error(`Expected dependency files did not change: ${missing.join(', ')}`);
	}
}

export async function apply(
	root: string,
	projects: readonly Project[],
	updates: readonly Update[],
	signal: AbortSignal,
	onOutput?: OutputCallback,
	gitConfig: readonly string[] = [],
): Promise<readonly string[]> {
	const groups = groupUpdates(projects, updates);
	const leases: string[] = [];
	try {
		await withStage('git', null, () => assertGitReady(root, signal, onOutput, gitConfig));
		for (const directory of [...new Set([...groups.keys()].map((scope) => scope.directory))].sort()) {
			const lease = join(directory, '.dependency-maintainer.lock');
			try {
				await mkdir(lease, {mode: 0o700});
			} catch (cause) {
				throw new Error(`Could not acquire update lock ${lease}. Is another update running?`, {cause});
			}
			leases.push(lease);
		}
		for (const lease of leases) {
			await writeFile(join(lease, 'owner.json'), JSON.stringify({pid: process.pid, root}));
		}
		const files = trackedPaths(projects, groups);
		const baseline = new Map<string, Snapshot | null>();
		for (const path of files) {
			baseline.set(path, await snapshot(join(root, path)));
		}

		for (const [scope, plans] of groups) {
			await withStage('installation', null, () =>
				updateGroup(
					root,
					scope,
					projects.filter((project) => project.scope === scope),
					plans,
					signal,
					onOutput,
				),
			);
		}

		const editable = editablePaths(groups);
		const verifiedFiles = new Map<string, Snapshot | null>();
		const changes: Change[] = [];
		for (const [path, original] of baseline) {
			const updated = await snapshot(join(root, path));
			verifiedFiles.set(path, updated);
			if (!editable.has(path)) {
				if (!(original === null && updated === null) && !sameSnapshot(original, updated)) {
					throw new Error(`File changed during the update: ${join(root, path)}`);
				}
			} else if (original && updated && !sameSnapshot(original, updated)) {
				changes.push({path, original, updated});
			} else if (!original || !updated) {
				throw new Error(`Missing input or updated file: ${join(root, path)}`);
			}
		}

		for (const [scope, plans] of groups) {
			const directory = join(root, scope.path);
			await withStage('verification', null, async () => {
				checkVersions(scope, await readLock(scope, directory), plans, 'updated');
				if (scope.verify) {
					await run(scope.verify, {cwd: directory, signal, timeoutMs: COMMAND_TIMEOUT_MS, stage: 'verification'}, onOutput);
				}
			});
		}
		for (const [path, file] of verifiedFiles) {
			await ensureSnapshot(join(root, path), file);
		}
		signal.throwIfAborted();

		const changed = changes.map(({path}) => path);
		if (changes.length > 0) {
			await withStage('verification', null, () => assertOnlyExpectedChanges(root, changes, signal, onOutput));
			signal.throwIfAborted();
			await git(root, ['add', '--', ...changed], signal, 'commit', onOutput);
			await git(root, ['commit', '-m', COMMIT_MESSAGE], signal, 'commit', onOutput);
			await git(root, ['push'], signal, 'push', onOutput, gitConfig);
		}
		return changed;
	} finally {
		await Promise.all(
			leases.map(async (lease) => {
				await rm(join(lease, 'owner.json'), {force: true});
				await rmdir(lease);
			}),
		);
	}
}
