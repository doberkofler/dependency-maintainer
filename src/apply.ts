import {cp, lstat, mkdir, mkdtemp, realpath, rm, rmdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';

import {applyEdits, findNodeAtLocation, parseTree, type Edit} from 'jsonc-parser';
import {parseDocument} from 'yaml';

import {runCommand} from './command.js';
import {readLock, type Lock} from './lockfile.js';
import {catalogReference, portablePath, sections, skipDirectory, type Project, type Scope} from './project.js';
import {ensureUnchanged, publish, RecoveryRequired, snapshot, type Change, type Snapshot} from './publishFiles.js';
import {type Update} from './scan.js';

type Planned = {readonly project: Project; readonly update: Update};
type OutputCallback = (line: string) => void;
type CommandOptions = {readonly cwd: string; readonly signal: AbortSignal; readonly timeoutMs?: number};
const STAGE_TIMEOUT_MS = 15 * 60_000;

async function run(command: readonly [string, ...string[]], options: CommandOptions, onOutput?: OutputCallback): Promise<void> {
	onOutput?.(`$ ${command.join(' ')}`);
	await runCommand(command, {...options, ...(onOutput === undefined ? {} : {onOutput})});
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

async function copySource(root: string, stage: string): Promise<void> {
	await cp(root, stage, {
		recursive: true,
		filter: async (path) => {
			const info = await lstat(path);
			if (info.isDirectory()) {
				return path === root || !skipDirectory(basename(path));
			}
			return info.isFile();
		},
	});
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
	stage: string,
	planned: readonly Planned[],
): Promise<readonly {file: string; exact: Snapshot; final: Snapshot}[]> {
	const manifests = new Map<string, Update[]>();
	const catalogs = new Map<string, Planned[]>();
	for (const item of planned) {
		const {project, update} = item;
		const reference = catalogReference(project, update.section, update.package);
		if (reference) {
			const file = join(stage, project.scope.path, 'pnpm-workspace.yaml');
			const catalogUpdates = catalogs.get(file) ?? [];
			catalogUpdates.push(item);
			catalogs.set(file, catalogUpdates);
		} else {
			const file = join(stage, project.path, 'package.json');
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

async function stageGroup(
	stage: string,
	scope: Scope,
	projects: readonly Project[],
	planned: readonly Planned[],
	signal: AbortSignal,
	onOutput?: OutputCallback,
): Promise<void> {
	if (!scope.verify) {
		throw new Error(`Verification is required for ${scope.path}.`);
	}
	const directory = join(stage, scope.path);
	const options = {cwd: directory, signal, timeoutMs: STAGE_TIMEOUT_MS};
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
	const manifests = await manifestChanges(stage, planned);
	for (const {file, exact} of manifests) {
		await writeFile(file, exact.bytes);
	}
	await run(lockOnly, options, onOutput);
	for (const {file, exact, final} of manifests) {
		await ensureUnchanged(file, exact);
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
		await ensureUnchanged(file, final);
	}
	if (lockPath) {
		await ensureUnchanged(lockPath, lockContents);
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

export async function apply(
	root: string,
	projects: readonly Project[],
	updates: readonly Update[],
	signal: AbortSignal,
	onOutput?: OutputCallback,
): Promise<readonly string[]> {
	const groups = groupUpdates(projects, updates);
	const leases: string[] = [];
	let temporary: string | undefined;
	let retain = false;
	try {
		for (const directory of [...groups.keys()].map((scope) => scope.directory).sort()) {
			const lease = join(directory, '.dependency-maintainer.lock');
			try {
				await mkdir(lease, {mode: 0o700});
			} catch (cause) {
				throw new Error(`Could not acquire update lock ${lease}. Is another update running?`, {cause});
			}
			leases.push(lease);
		}
		temporary = await realpath(await mkdtemp(join(tmpdir(), 'dependency-maintainer-')));
		const backup = join(temporary, 'originals');
		const stage = join(temporary, 'checkout');
		for (const lease of leases) {
			await writeFile(join(lease, 'owner.json'), JSON.stringify({pid: process.pid, stage}));
		}
		await copySource(root, stage);
		const files = trackedPaths(projects, groups);
		const baseline = new Map<string, Snapshot | null>();
		for (const path of files) {
			const original = await snapshot(join(stage, path));
			await ensureUnchanged(join(root, path), original);
			baseline.set(path, original);
		}

		for (const [scope, plans] of groups) {
			await stageGroup(
				stage,
				scope,
				projects.filter((project) => project.scope === scope),
				plans,
				signal,
				onOutput,
			);
		}
		const editable = editablePaths(groups);
		const verifiedFiles = new Map<string, Snapshot | null>();
		const changes: Change[] = [];
		for (const [path, original] of baseline) {
			if (!editable.has(path)) {
				await ensureUnchanged(join(stage, path), original);
			}
			const updated = await snapshot(join(stage, path));
			verifiedFiles.set(path, updated);
			if (editable.has(path)) {
				if (!original || !updated) {
					throw new Error(`Missing input or staged file: ${path}`);
				}
				if (!original.bytes.equals(updated.bytes)) {
					changes.push({path, original, updated: {...updated, mode: original.mode}});
				}
			}
		}
		for (const [scope, plans] of groups) {
			const directory = join(stage, scope.path);
			checkVersions(scope, await readLock(scope, directory), plans, 'updated');
			if (scope.verify) {
				await run(scope.verify, {cwd: directory, signal, timeoutMs: STAGE_TIMEOUT_MS}, onOutput);
			}
		}
		for (const [path, file] of verifiedFiles) {
			await ensureUnchanged(join(stage, path), file);
		}
		for (const {path, original} of changes) {
			const file = join(backup, path);
			await mkdir(dirname(file), {recursive: true});
			await writeFile(file, original.bytes, {mode: original.mode});
		}
		await publish(root, changes, baseline, backup, signal);
		return changes.map(({path}) => path);
	} catch (error) {
		retain = error instanceof RecoveryRequired;
		throw error;
	} finally {
		if (!retain) {
			try {
				if (temporary) {
					await rm(temporary, {recursive: true, force: true});
				}
			} finally {
				await Promise.all(
					leases.map(async (lease) => {
						await rm(join(lease, 'owner.json'), {force: true});
						await rmdir(lease);
					}),
				);
			}
		}
	}
}
