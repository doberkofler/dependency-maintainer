import {readFile, readdir} from 'node:fs/promises';
import {join, relative, sep} from 'node:path';

import {minimatch} from 'minimatch';
import {parse} from 'yaml';
import {z} from 'zod';

import {errorMessage, type Config} from './config.js';

export const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;
export type Section = (typeof sections)[number];
export type Manager = 'npm' | 'pnpm';

const declarations = z.record(z.string(), z.string()).default({});
const workspacePatterns = z.array(z.string().min(1));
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
});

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
};
export type Project = {
	readonly directory: string;
	readonly path: string;
	readonly manifest: Manifest;
	readonly scope: Scope;
};
export type Problem = {readonly project: string; readonly message: string};
export type Inventory = {readonly projects: readonly Project[]; readonly problems: readonly Problem[]};

type Candidate = {
	readonly directory: string;
	readonly path: string;
	readonly files: ReadonlySet<string>;
	readonly manifest: Manifest;
	readonly workspace: readonly string[] | undefined;
};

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

async function readCandidate(directory: string, path: string, files: ReadonlySet<string>): Promise<Candidate> {
	const manifest = manifestSchema.parse(JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')));
	const npm = Array.isArray(manifest.workspaces) ? manifest.workspaces : manifest.workspaces?.packages;
	let workspace = npm;
	if (files.has('pnpm-workspace.yaml')) {
		const document = pnpmWorkspaceSchema.parse(parse(await readFile(join(directory, 'pnpm-workspace.yaml'), 'utf8')) ?? {});
		if (document.sharedWorkspaceLockfile === false) {
			throw new Error('pnpm workspaces with separate lockfiles are unsupported.');
		}
		workspace = document.packages ?? ['**'];
	}
	return {directory, path, files, manifest, workspace};
}

async function walk(root: string, directory: string, config: Config, candidates: Candidate[], problems: Problem[]): Promise<void> {
	const path = portablePath(root, directory);
	try {
		const entries = await readdir(directory, {withFileTypes: true});
		const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
		if (files.has('package.json') || files.has('pnpm-workspace.yaml')) {
			try {
				candidates.push(await readCandidate(directory, path, files));
			} catch (error) {
				problems.push({project: path, message: errorMessage(error)});
			}
		}
		for (const entry of entries) {
			if (entry.isDirectory() && !skipDirectory(entry.name)) {
				const child = join(directory, entry.name);
				if (!config.exclude.some((pattern) => matches(portablePath(root, child), pattern))) {
					await walk(root, child, config, candidates, problems);
				}
			}
		}
	} catch (error) {
		problems.push({project: path, message: errorMessage(error)});
	}
}

function evidence(candidate: Candidate): Set<string> {
	const sources = new Set<string>();
	const manager = candidate.manifest.packageManager;
	if (manager !== undefined) {
		const name = /^([a-z]+)@.+$/.exec(manager)?.[1];
		if (!name) {
			throw new Error(`Invalid packageManager: ${manager}`);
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
		throw new Error(
			sources.size ? `Unsupported or conflicting package managers: ${[...sources].join(', ')}` : 'No npm or pnpm manager evidence.',
		);
	}
	if (manager === 'pnpm' && candidate.workspace !== undefined && !candidate.files.has('pnpm-workspace.yaml')) {
		throw new Error('pnpm workspace must use pnpm-workspace.yaml.');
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
	};
}

function owningWorkspace(candidate: Candidate, workspaces: readonly Candidate[]): Candidate {
	let owner = candidate;
	for (const workspace of workspaces) {
		const path = portablePath(workspace.directory, candidate.directory);
		const inside = path !== '.' && path !== '..' && !path.startsWith('../');
		if (inside && workspace.workspace && memberOf(path, workspace.workspace)) {
			if (candidate.workspace) {
				throw new Error(`Nested workspace is also a member of ${workspace.path}.`);
			}
			if (owner === candidate || owner.directory.length < workspace.directory.length) {
				owner = workspace;
			}
		}
	}
	return owner;
}

export async function discover(root: string, config: Config): Promise<Inventory> {
	const candidates: Candidate[] = [];
	const problems: Problem[] = [];
	await walk(root, root, config, candidates, problems);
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
				throw new Error(`Workspace member has independent or conflicting manager configuration (workspace: ${owner.path}).`);
			}
			projects.push({directory: candidate.directory, path: candidate.path, manifest: candidate.manifest, scope});
		} catch (error) {
			problems.push({project: candidate.path, message: errorMessage(error)});
		}
	}
	return {projects: projects.sort((left, right) => left.path.localeCompare(right.path, 'en')), problems};
}
