import {gt, lte, major, minor, patch, prerelease, rcompare, satisfies, valid, validRange} from 'semver';
import {z} from 'zod';

import {runCommand} from './command.js';
import {errorMessage, type Config} from './config.js';
import {readLock, type Lock} from './lockfile.js';
import {portablePath, sections, type Inventory, type Problem, type Project, type Scope, type Section} from './project.js';

type Declaration = {
	readonly id: string;
	readonly project: string;
	readonly section: Section;
	readonly package: string;
	readonly declared: string;
};
type State = 'update' | 'manual' | 'deferred' | 'unsupported';
export type Finding = Declaration & {
	readonly status: State;
	readonly reason: string;
	readonly current?: string;
	readonly latest?: string;
	readonly target?: string;
	readonly replacement?: string;
};
export type Update = Finding & {readonly status: 'update'; readonly target: string; readonly replacement: string};
export type Report = {
	readonly version: 1;
	readonly projects: readonly {readonly path: string; readonly manager: Scope['manager']; readonly workspace: string}[];
	readonly findings: readonly Finding[];
	readonly problems: readonly Problem[];
};

const packageName = /^(?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*$/i;
const metadataSchema = z.object({
	versions: z.array(z.string()),
	'dist-tags': z.object({latest: z.string()}),
});
const registrySchema = z.union([metadataSchema, z.tuple([metadataSchema]).transform(([entry]) => entry)]);
const LOOKUP_CONCURRENCY = 8;

function declarations(project: Project): Declaration[] {
	return sections.flatMap((section) =>
		Object.entries(project.manifest[section]).map(([name, declared]) => ({
			id: `${project.path}:${section}:${name}`,
			project: project.path,
			section,
			package: name,
			declared,
		})),
	);
}

function unsupported(declaration: Declaration): string | undefined {
	if (declaration.section === 'peerDependencies') {
		return 'Peer dependency compatibility ranges require manual review.';
	}
	if (!packageName.test(declaration.package) || validRange(declaration.declared) === null) {
		return 'Only registry packages with SemVer declarations are compared.';
	}
	return undefined;
}

function isNonBreaking(current: string, target: string): boolean {
	return (
		!prerelease(current) &&
		!prerelease(target) &&
		major(current) === major(target) &&
		(major(current) !== 0 || (minor(current) === minor(target) && (minor(current) !== 0 || patch(current) === patch(target))))
	);
}

function replacementFor(range: string, target: string): string | undefined {
	if (satisfies(target, range)) {
		return range;
	}
	const prefix = /^[~^=]/.exec(range)?.[0] ?? '';
	return valid(range.slice(prefix.length)) ? `${prefix}${target}` : undefined;
}

async function lookup(scope: Scope, name: string, signal: AbortSignal): Promise<z.output<typeof metadataSchema>> {
	const args: [string, ...string[]] = [scope.manager, 'view', `${name}@latest`, 'versions', 'dist-tags', '--json'];
	if (scope.manager === 'npm') {
		args.push('--fetch-retries=0');
	} else if (!scope.workspace) {
		args.push('--ignore-workspace');
	}
	const text = await runCommand(args, {cwd: scope.directory, signal});
	return registrySchema.parse(JSON.parse(text));
}

type DecideOptions = {readonly requireVerification: boolean};

function decide(
	declaration: Declaration,
	current: string,
	metadata: z.output<typeof metadataSchema>,
	project: Project,
	config: Config,
	options: DecideOptions,
): Finding | undefined {
	const latest = valid(metadata['dist-tags'].latest);
	if (!latest) {
		throw new Error('Registry latest tag is not a SemVer release.');
	}
	if (!gt(latest, current)) {
		return undefined;
	}

	const result = {...declaration, current, latest};
	const defer = (version: string): string | undefined =>
		config.defer.find(
			(rule) =>
				rule.package === declaration.package &&
				(rule.project === undefined || rule.project === project.path) &&
				satisfies(version, rule.to, {includePrerelease: true}),
		)?.reason;
	const latestDeferred = defer(latest);
	const versions = [latest, ...metadata.versions]
		.flatMap((version) => valid(version) ?? [])
		.filter((version) => gt(version, current) && lte(version, latest))
		.sort(rcompare);
	const target = versions.find(
		(version) =>
			isNonBreaking(current, version) && replacementFor(declaration.declared, version) !== undefined && defer(version) === undefined,
	);
	const replacement = target === undefined ? undefined : replacementFor(declaration.declared, target);
	const occurrences = sections
		.filter((section) => section !== 'peerDependencies')
		.filter((section) => Object.hasOwn(project.manifest[section], declaration.package)).length;
	if (
		target !== undefined &&
		replacement !== undefined &&
		(project.scope.verify !== undefined || !options.requireVerification) &&
		occurrences === 1
	) {
		let reason = replacement === declaration.declared ? 'Lockfile refresh only.' : 'Update the declaration and lockfile.';
		if (target !== latest) {
			reason += ` Latest ${latest} requires review${latestDeferred ? `: ${latestDeferred}` : ''}.`;
		}
		return {...result, status: 'update', target, replacement, reason};
	}

	if (target !== undefined) {
		const reason =
			occurrences > 1
				? 'Declared in multiple install sections.'
				: options.requireVerification
					? 'Configure verification before applying updates.'
					: 'Unsupported declaration change.';
		return {...result, status: 'manual', target, reason};
	}
	return latestDeferred
		? {...result, status: 'deferred', reason: latestDeferred}
		: {...result, status: 'manual', reason: 'Potentially breaking release or unsupported declaration change.'};
}

function taskQueue(
	projects: readonly Project[],
	locks: ReadonlyMap<Scope, Lock>,
	report: {findings: Finding[]; problems: Problem[]},
	config: Config,
	options: DecideOptions,
	signal: AbortSignal,
): (() => Promise<void>)[] {
	const lookups = new Map<Scope, Map<string, ReturnType<typeof lookup>>>();
	return projects.flatMap((project) => {
		const lock = locks.get(project.scope);
		const cache = lookups.get(project.scope) ?? new Map<string, ReturnType<typeof lookup>>();
		lookups.set(project.scope, cache);
		const member = portablePath(project.scope.directory, project.directory);
		return declarations(project).map((declaration) => async () => {
			try {
				const reason = unsupported(declaration);
				if (reason) {
					report.findings.push({...declaration, status: 'unsupported', reason});
					return;
				}
				if (!lock) {
					return;
				}
				const locked = lock(member, declaration.section, declaration.package);
				if (!locked || locked.specifier !== declaration.declared) {
					throw new Error('No matching locked version. Refresh the lockfile with your package manager first.');
				}
				if (locked.version === null) {
					report.findings.push({
						...declaration,
						status: 'unsupported',
						reason: 'The lockfile resolves this dependency to a local package.',
					});
					return;
				}
				if (!satisfies(locked.version, declaration.declared, {includePrerelease: true})) {
					throw new Error('Locked version does not satisfy the declaration.');
				}
				const metadata = cache.get(declaration.package) ?? lookup(project.scope, declaration.package, signal);
				cache.set(declaration.package, metadata);
				const finding = decide(declaration, locked.version, await metadata, project, config, options);
				if (finding) {
					report.findings.push(finding);
				}
			} catch (error) {
				signal.throwIfAborted();
				report.problems.push({project: project.path, message: `${declaration.package}: ${errorMessage(error)}`});
			}
		});
	});
}

export type ScanOptions = {readonly requireVerification?: boolean};

export async function scan(
	inventory: Inventory,
	requestedProject: string | undefined,
	config: Config,
	signal: AbortSignal,
	scanOptions: ScanOptions = {},
): Promise<Report> {
	const options: DecideOptions = {requireVerification: scanOptions.requireVerification ?? true};
	const projects = inventory.projects.filter((project) => requestedProject === undefined || project.path === requestedProject);
	if (requestedProject !== undefined && projects.length === 0) {
		throw new Error(`Unknown or unsupported project: ${requestedProject}`);
	}
	const relevantPaths = new Set(projects.flatMap(({path, scope}) => [path, scope.path]));
	const problems = inventory.problems.filter(({project}) => requestedProject === undefined || relevantPaths.has(project));
	const findings: Finding[] = [];
	const locks = new Map<Scope, Lock>();
	const scopes = new Set(
		projects.filter((project) => declarations(project).some((item) => unsupported(item) === undefined)).map(({scope}) => scope),
	);
	await Promise.all(
		[...scopes].map(async (scope) => {
			try {
				locks.set(scope, await readLock(scope));
			} catch (error) {
				problems.push({project: scope.path, message: errorMessage(error)});
			}
		}),
	);
	const tasks = taskQueue(projects, locks, {findings, problems}, config, options, signal);
	let next = 0;
	async function worker(): Promise<void> {
		for (;;) {
			signal.throwIfAborted();
			const task = tasks[next++];
			if (!task) {
				return;
			}
			await task();
		}
	}
	const workers = await Promise.allSettled(Array.from({length: Math.min(tasks.length, LOOKUP_CONCURRENCY)}, worker));
	signal.throwIfAborted();
	for (const result of workers) {
		if (result.status === 'rejected') {
			throw new Error(`Scan worker failed: ${errorMessage(result.reason)}`, {cause: result.reason});
		}
	}
	findings.sort((left, right) => left.id.localeCompare(right.id, 'en'));
	problems.sort((left, right) => left.project.localeCompare(right.project, 'en') || left.message.localeCompare(right.message, 'en'));
	return {
		version: 1,
		projects: projects.map(({path, scope}) => ({path, manager: scope.manager, workspace: scope.path})),
		findings,
		problems,
	};
}

export function isUpdate(finding: Finding): finding is Update {
	return finding.status === 'update' && finding.target !== undefined && finding.replacement !== undefined;
}
