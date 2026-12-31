import {execFile} from 'node:child_process';
import {readFile, readdir, realpath} from 'node:fs/promises';
import {join, posix, relative, sep} from 'node:path';
import {promisify} from 'node:util';

import {minimatch} from 'minimatch';
import {parse} from 'yaml';
import {z} from 'zod';

import {errorMessage, type Config} from './config.js';

const exec = promisify(execFile);

export const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;
export type Section = (typeof sections)[number];
export type Manager = 'npm' | 'pnpm';

export type ProblemSeverity = 'error' | 'warning' | 'info';
export type ProblemCode =
	| 'discovery-error'
	| 'invalid-manifest'
	| 'invalid-workspace'
	| 'unsupported-manager'
	| 'workspace-conflict'
	| 'working-copy-conflict'
	| 'nested-repository'
	| 'gitignored-project'
	| 'scan-lockfile'
	| 'scan-policy'
	| 'package-scan-failed'
	| 'peer-check-failed';

export type Problem = {
	readonly project: string;
	readonly message: string;
	readonly code: ProblemCode;
	readonly severity: ProblemSeverity;
	readonly suggestion: string;
};

/** Builds a structured discovery or scan diagnostic. */
export function problem(input: Omit<Problem, 'severity' | 'suggestion'> & Partial<Pick<Problem, 'severity' | 'suggestion'>>): Problem {
	const severity = input.severity ?? 'error';
	const suggestion =
		input.suggestion ??
		(severity === 'error'
			? 'Resolve the reported issue, or exclude an unrelated fixture, template, or generated directory.'
			: 'No action is required unless this directory should be maintained.');
	return {...input, severity, suggestion};
}

/** Returns whether a diagnostic blocks automatic updates. */
export function isBlockingProblem(item: Pick<Problem, 'severity'>): boolean {
	return (item.severity ?? 'error') !== 'info';
}

/** Filters diagnostics that block updates while preserving informational entries in reports. */
export function blockingProblems<T extends Pick<Problem, 'severity'>>(problems: readonly T[]): T[] {
	return problems.filter(isBlockingProblem);
}

const declarations = z.record(z.string(), z.string()).default({});
const workspacePatterns = z.array(z.string().min(1));
const catalogEntries = z.record(z.string(), z.string());
const manifestSchema = z.looseObject({
	name: z.string().optional(),
	packageManager: z.string().optional(),
	scripts: z.record(z.string(), z.string()).optional(),
	workspaces: z.union([workspacePatterns, z.object({packages: workspacePatterns})]).optional(),
	dependencies: declarations,
	devDependencies: declarations,
	optionalDependencies: declarations,
	peerDependencies: declarations,
});
const pnpmWorkspaceSchema = z.object({
	packages: workspacePatterns.optional(),
	sharedWorkspaceLockfile: z.boolean().optional(),
	catalog: catalogEntries.optional(),
	catalogs: z.record(z.string(), catalogEntries).optional(),
});

type Catalogs = Readonly<Record<string, Readonly<Record<string, string>>>>;
export type Manifest = z.output<typeof manifestSchema>;
export type VerifySource = 'configured' | 'verify' | 'ci';
export type Scope = {
	readonly directory: string;
	readonly path: string;
	readonly manager: Manager;
	readonly workspace: boolean;
	readonly lockfile: string | null;
	readonly verify: readonly [string, ...string[]] | undefined;
	readonly verifySource?: VerifySource | undefined;
	readonly verifyWarning?: string | null | undefined;
	readonly catalogs?: Catalogs | undefined;
};
export type CatalogReference = {
	readonly section: Section;
	readonly package: string;
	readonly catalog: string;
	readonly reference: string;
	readonly declared: string;
};
export type Project = {
	readonly directory: string;
	readonly path: string;
	readonly manifest: Manifest;
	readonly scope: Scope;
	readonly catalogReferences?: readonly CatalogReference[];
};
export type UnsupportedProject = {
	readonly path: string;
	readonly manager: string | null;
	readonly reason: string;
};
export type Inventory = {
	readonly projects: readonly Project[];
	readonly unsupported: readonly UnsupportedProject[];
	readonly problems: readonly Problem[];
};

type CandidateSeed = {
	readonly directory: string;
	readonly path: string;
	readonly files: ReadonlySet<string>;
};

type Candidate = CandidateSeed & {
	readonly manifest: Manifest;
	readonly workspace: readonly string[] | undefined;
	readonly catalogs: Catalogs;
};

class DiscoveryError extends Error {
	readonly code: ProblemCode;
	readonly suggestion: string | undefined;

	constructor(code: ProblemCode, message: string, options: {readonly cause?: unknown; readonly suggestion?: string} = {}) {
		super(message, options.cause === undefined ? undefined : {cause: options.cause});
		this.code = code;
		this.suggestion = options.suggestion;
	}
}

const ignoredDirectories = new Set(['node_modules', 'bower_components', 'vendor', 'dist', 'build', 'coverage']);
const lockfiles = {
	'package-lock.json': 'npm',
	'npm-shrinkwrap.json': 'npm',
	'pnpm-lock.yaml': 'pnpm',
	'yarn.lock': 'yarn',
	'bun.lock': 'bun',
	'bun.lockb': 'bun',
} as const;

export function portablePath(parent: string, child: string): string {
	return relative(parent, child).split(sep).join('/') || '.';
}

export function catalogReference(project: Project, section: Section, name: string): CatalogReference | undefined {
	return project.catalogReferences?.find((entry) => entry.section === section && entry.package === name);
}

export function skipDirectory(name: string): boolean {
	return name.startsWith('.') || ignoredDirectories.has(name);
}

function matches(path: string, glob: string): boolean {
	return minimatch(path, glob.replace(/^\.\//, '').replace(/\/+$/, ''), {dot: true, nonegate: true, nocomment: true});
}

function memberOf(path: string, patterns: readonly string[]): boolean {
	return (
		patterns.some((pattern) => !pattern.startsWith('!') && matches(path, pattern)) &&
		!patterns.some((pattern) => pattern.startsWith('!') && matches(path, pattern.slice(1)))
	);
}

async function readCandidate(seed: CandidateSeed): Promise<Candidate> {
	const {directory, path, files} = seed;
	let manifest: Manifest;
	try {
		manifest = manifestSchema.parse(JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')));
	} catch (cause) {
		throw new DiscoveryError('invalid-manifest', errorMessage(cause), {
			cause,
			suggestion: 'Correct or remove package.json, or exclude an unrelated fixture or template directory.',
		});
	}
	const npm = Array.isArray(manifest.workspaces) ? manifest.workspaces : manifest.workspaces?.packages;
	let workspace = npm;
	let catalogs: Catalogs = {};
	if (files.has('pnpm-workspace.yaml')) {
		try {
			const document = pnpmWorkspaceSchema.parse(parse(await readFile(join(directory, 'pnpm-workspace.yaml'), 'utf8')) ?? {});
			if (document.sharedWorkspaceLockfile === false) {
				throw new DiscoveryError('invalid-workspace', 'pnpm workspaces with separate lockfiles are unsupported.');
			}
			workspace = document.packages ?? ['**'];
			catalogs = {...(document.catalogs ?? {}), ...(document.catalog === undefined ? {} : {default: document.catalog})};
		} catch (cause) {
			if (cause instanceof DiscoveryError) {
				throw cause;
			}
			throw new DiscoveryError('invalid-workspace', errorMessage(cause), {
				cause,
				suggestion: 'Correct or remove pnpm-workspace.yaml, or exclude an unrelated fixture or template directory.',
			});
		}
	}
	return {directory, path, files, manifest, workspace, catalogs};
}

function resolveManifest(manifest: Manifest, catalogs: Catalogs | undefined): {manifest: Manifest; catalogReferences: CatalogReference[]} {
	const catalogReferences: CatalogReference[] = [];
	const resolved: Manifest = {
		...manifest,
		dependencies: {...manifest.dependencies},
		devDependencies: {...manifest.devDependencies},
		optionalDependencies: {...manifest.optionalDependencies},
		peerDependencies: {...manifest.peerDependencies},
	};
	for (const section of sections) {
		for (const [name, declared] of Object.entries(manifest[section])) {
			if (!declared.startsWith('catalog:')) {
				continue;
			}
			const catalog = declared.slice('catalog:'.length) || 'default';
			const value = catalogs?.[catalog]?.[name];
			if (value === undefined) {
				continue;
			}
			resolved[section][name] = value;
			catalogReferences.push({section, package: name, catalog, reference: declared, declared: value});
		}
	}
	return {manifest: resolved, catalogReferences};
}

const gitProjectPathspecs = ['package.json', ':(glob)**/package.json', 'pnpm-workspace.yaml', ':(glob)**/pnpm-workspace.yaml'];

async function gitProjectDirectories(root: string): Promise<ReadonlySet<string> | null> {
	try {
		const [{stdout: top}, resolvedRoot] = await Promise.all([
			exec('git', ['-C', root, 'rev-parse', '--show-toplevel'], {timeout: 10_000}),
			realpath(root),
		]);
		if ((await realpath(top.trim())) !== resolvedRoot) {
			return null;
		}
		const {stdout} = await exec(
			'git',
			['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '--', ...gitProjectPathspecs],
			{
				timeout: 30_000,
				maxBuffer: 4 * 1024 * 1024,
			},
		);
		const directories = new Set<string>();
		for (const file of stdout.split('\n')) {
			if (file.length === 0) {
				continue;
			}
			directories.add(posix.dirname(file));
		}
		return directories;
	} catch {
		return null;
	}
}

async function walk(
	root: string,
	directory: string,
	config: Config,
	seeds: CandidateSeed[],
	problems: Problem[],
	gitDirectories: ReadonlySet<string> | null,
): Promise<void> {
	const path = portablePath(root, directory);
	try {
		const entries = await readdir(directory, {withFileTypes: true});
		const names = new Set(entries.map((entry) => entry.name));
		const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
		const nestedRepository = path !== '.' && names.has('.git');
		if (nestedRepository && !config.discovery.includeNestedRepositories) {
			problems.push(
				problem({
					project: path,
					code: 'nested-repository',
					severity: 'info',
					message: 'Nested Git repository or worktree skipped.',
					suggestion: 'Keep generated worktrees outside the maintained checkout or enable includeNestedRepositories.',
				}),
			);
			return;
		}
		const applicableGitDirectories = nestedRepository ? null : gitDirectories;
		if (files.has('package.json') || files.has('pnpm-workspace.yaml')) {
			if (applicableGitDirectories === null || applicableGitDirectories.has(path)) {
				seeds.push({directory, path, files});
			} else {
				problems.push(
					problem({
						project: path,
						code: 'gitignored-project',
						severity: 'info',
						message: 'Git-ignored project directory skipped.',
						suggestion: 'No action is required. Remove the ignore rule if this project should be maintained.',
					}),
				);
			}
		}
		for (const entry of entries) {
			if (entry.isDirectory() && !skipDirectory(entry.name)) {
				const child = join(directory, entry.name);
				if (!config.exclude.some((pattern) => matches(portablePath(root, child), pattern))) {
					await walk(root, child, config, seeds, problems, applicableGitDirectories);
				}
			}
		}
	} catch (error) {
		problems.push(
			problem({
				project: path,
				code: 'discovery-error',
				message: errorMessage(error),
				suggestion: 'Check directory permissions, or exclude an unrelated fixture or generated directory.',
			}),
		);
	}
}

function seedProblem(error: unknown, projectPath: string): Problem {
	if (error instanceof DiscoveryError) {
		return problem({
			project: projectPath,
			code: error.code,
			message: error.message,
			...(error.suggestion === undefined ? {} : {suggestion: error.suggestion}),
		});
	}
	return problem({
		project: projectPath,
		code: 'invalid-manifest',
		message: errorMessage(error),
		suggestion: 'Correct or remove package.json, or exclude an unrelated fixture or template directory.',
	});
}

function recordSeedFailure(error: unknown, path: string, problems: Problem[], unsupported: UnsupportedProject[]): void {
	const item = seedProblem(error, path);
	problems.push(item);
	unsupported.push({path, manager: null, reason: item.message});
}

async function parseCandidates(
	seeds: readonly CandidateSeed[],
	problems: Problem[],
	unsupported: UnsupportedProject[],
): Promise<Candidate[]> {
	const candidates: Candidate[] = [];
	for (const seed of seeds) {
		try {
			candidates.push(await readCandidate(seed));
		} catch (error) {
			recordSeedFailure(error, seed.path, problems, unsupported);
		}
	}
	return candidates;
}

async function workspaceCandidates(
	seeds: readonly CandidateSeed[],
	problems: Problem[],
	unsupported: UnsupportedProject[],
): Promise<Candidate[]> {
	const rootSeed = seeds.find((seed) => seed.path === '.');
	if (rootSeed === undefined) {
		return [];
	}
	let root: Candidate;
	try {
		root = await readCandidate(rootSeed);
	} catch (error) {
		recordSeedFailure(error, rootSeed.path, problems, unsupported);
		return [];
	}
	const byPath = new Map<string, Candidate>([[root.path, root]]);
	const owners: Candidate[] = root.workspace === undefined ? [] : [root];
	const pending = new Map(seeds.filter((seed) => seed.path !== '.').map((seed) => [seed.path, seed]));
	let changed = true;
	while (changed) {
		changed = false;
		for (const [path, seed] of pending) {
			if (
				!owners.some((owner) => owner.workspace !== undefined && memberOf(portablePath(owner.directory, seed.directory), owner.workspace))
			) {
				continue;
			}
			try {
				const candidate = await readCandidate(seed);
				byPath.set(path, candidate);
				if (candidate.workspace !== undefined) {
					owners.push(candidate);
				}
				changed = true;
			} catch (error) {
				recordSeedFailure(error, path, problems, unsupported);
			}
			pending.delete(path);
		}
	}
	return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path, 'en'));
}

function evidence(candidate: Candidate): Set<string> {
	const sources = new Set<string>();
	const manager = candidate.manifest.packageManager;
	if (manager !== undefined) {
		const name = /^([a-z]+)@.+$/.exec(manager)?.[1];
		if (!name) {
			throw new DiscoveryError('invalid-manifest', `Invalid packageManager: ${manager}`, {
				suggestion: 'Use a packageManager value such as npm@12 or pnpm@12.',
			});
		}
		sources.add(name);
	}
	for (const [file, name] of Object.entries(lockfiles)) {
		if (candidate.files.has(file)) {
			sources.add(name);
		}
	}
	if (candidate.files.has('pnpm-workspace.yaml')) {
		sources.add('pnpm');
	} else if (candidate.workspace !== undefined && sources.size === 0) {
		sources.add('npm');
	}
	return sources;
}

function createScope(candidate: Candidate, config: Config): Scope {
	const sources = evidence(candidate);
	const [manager] = sources;
	if (sources.size !== 1 || (manager !== 'npm' && manager !== 'pnpm')) {
		throw new DiscoveryError(
			'unsupported-manager',
			sources.size ? `Unsupported or conflicting package managers: ${[...sources].join(', ')}` : 'No npm or pnpm manager evidence.',
			{
				suggestion: 'Declare packageManager or a supported lockfile, or exclude an unrelated fixture or template directory.',
			},
		);
	}
	if (manager === 'pnpm' && candidate.workspace !== undefined && !candidate.files.has('pnpm-workspace.yaml')) {
		throw new DiscoveryError('invalid-workspace', 'pnpm workspace must use pnpm-workspace.yaml.', {
			suggestion: 'Declare workspace membership in pnpm-workspace.yaml.',
		});
	}
	const names = manager === 'pnpm' ? ['pnpm-lock.yaml'] : ['npm-shrinkwrap.json', 'package-lock.json'];
	const lockfile = names.find((name) => candidate.files.has(name)) ?? null;
	const configured = Object.hasOwn(config.verifyByProject, candidate.path) ? config.verifyByProject[candidate.path] : config.verify;
	let verify: readonly [string, ...string[]] | undefined = configured;
	let verifySource: VerifySource | undefined = configured === undefined ? undefined : 'configured';
	let verifyWarning: string | null = null;
	if (verify === undefined) {
		const scripts = candidate.manifest.scripts ?? {};
		if ((scripts['verify'] ?? '').trim().length > 0) {
			verify = [manager, 'run', 'verify'];
			verifySource = 'verify';
		} else if ((scripts['ci'] ?? '').trim().length > 0) {
			verify = [manager, 'run', 'ci'];
			verifySource = 'ci';
			verifyWarning = 'No "verify" script found; using the "ci" script. Prefer a "verify" script for consistent local and CI verification.';
		} else {
			verifyWarning = 'No "verify" or "ci" script found. Add a "verify" script or configure verification to enable automatic updates.';
		}
	}
	return {
		directory: candidate.directory,
		path: candidate.path,
		manager,
		workspace: candidate.workspace !== undefined,
		lockfile,
		verify,
		...(verifySource === undefined ? {} : {verifySource}),
		...(verifyWarning === null ? {} : {verifyWarning}),
		...(Object.keys(candidate.catalogs).length === 0 ? {} : {catalogs: candidate.catalogs}),
	};
}

function owningWorkspace(candidate: Candidate, workspaces: readonly Candidate[]): Candidate {
	let owner = candidate;
	for (const workspace of workspaces) {
		const path = portablePath(workspace.directory, candidate.directory);
		const inside = path !== '.' && path !== '..' && !path.startsWith('../');
		if (inside && workspace.workspace && memberOf(path, workspace.workspace)) {
			if (candidate.workspace) {
				throw new DiscoveryError('workspace-conflict', `Nested workspace is also a member of ${workspace.path}.`, {
					suggestion: 'Remove the overlapping workspace declaration or exclude one of the projects.',
				});
			}
			if (owner === candidate || owner.directory.length < workspace.directory.length) {
				owner = workspace;
			}
		}
	}
	return owner;
}

/** Discovers npm and pnpm projects using the configured filesystem, Git, and workspace rules. */
export async function discover(root: string, config: Config): Promise<Inventory> {
	const seeds: CandidateSeed[] = [];
	const problems: Problem[] = [];
	const unsupported: UnsupportedProject[] = [];
	const useGit = config.discovery.respectGitignore && config.discovery.mode !== 'recursive';
	const gitDirectories = useGit ? await gitProjectDirectories(root) : null;
	await walk(root, root, config, seeds, problems, gitDirectories);
	const candidates =
		config.discovery.mode === 'workspace'
			? await workspaceCandidates(seeds, problems, unsupported)
			: await parseCandidates(seeds, problems, unsupported);
	const workspaces = candidates.filter((candidate) => candidate.workspace !== undefined);
	const scopes = new Map<Candidate, Scope>();
	const projects: Project[] = [];
	for (const candidate of candidates) {
		try {
			const owner = owningWorkspace(candidate, workspaces);
			const scope = scopes.get(owner) ?? createScope(owner, config);
			scopes.set(owner, scope);
			const memberLock = Object.keys(lockfiles).find((file) => candidate.files.has(file));
			if (candidate !== owner && (memberLock || [...evidence(candidate)].some((manager) => manager !== scope.manager))) {
				throw new DiscoveryError(
					'workspace-conflict',
					`Workspace member has independent or conflicting manager configuration (workspace: ${owner.path}).`,
					{suggestion: 'Align the member with its workspace manager or remove its independent workspace configuration.'},
				);
			}
			const resolved = resolveManifest(candidate.manifest, scope.catalogs);
			projects.push({
				directory: candidate.directory,
				path: candidate.path,
				manifest: resolved.manifest,
				scope,
				...(resolved.catalogReferences.length === 0 ? {} : {catalogReferences: resolved.catalogReferences}),
			});
		} catch (error) {
			const item = seedProblem(error, candidate.path);
			problems.push(item);
			let manager: string | null = null;
			try {
				[manager = null] = evidence(candidate);
			} catch {
				manager = null;
			}
			unsupported.push({path: candidate.path, manager, reason: item.message});
		}
	}
	return {
		projects: projects.sort((left, right) => left.path.localeCompare(right.path, 'en')),
		unsupported: unsupported.sort((left, right) => left.path.localeCompare(right.path, 'en')),
		problems,
	};
}
