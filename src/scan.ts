import {minimatch} from 'minimatch';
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
type State = 'update' | 'manual' | 'deferred' | 'linked' | 'unsupported';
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
	readonly projects: readonly {
		readonly path: string;
		readonly manager: Scope['manager'];
		readonly workspace: string;
		readonly lockfile: string | null;
		readonly verify: readonly string[] | null;
	}[];
	readonly findings: readonly Finding[];
	readonly problems: readonly Problem[];
};

const packageName = /^(?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*$/i;
const metadataSchema = z.object({
	versions: z.array(z.string()),
	'dist-tags': z.object({latest: z.string()}),
	time: z.record(z.string(), z.string()).optional(),
});
const registrySchema = z.union([metadataSchema, z.tuple([metadataSchema]).transform(([entry]) => entry)]);
const releaseAgeSchema = z.number().int().nonnegative().nullable();
const releaseAgeExcludeSchema = z
	.array(z.string())
	.nullable()
	.transform((value) => value ?? []);
const releaseAgeIgnoreMissingTimeSchema = z
	.boolean()
	.nullable()
	.transform((value) => value ?? true);
const referenceTimeSchema = z
	.string()
	.nullable()
	.transform((value) => value ?? undefined);
const LOOKUP_CONCURRENCY = 8;

type Metadata = z.output<typeof metadataSchema>;
type Policy = {
	readonly minimumReleaseAge: number;
	readonly exclude: readonly string[];
	readonly referenceTime: number;
	readonly ignoreMissingTime: boolean;
};

const noReleaseAgePolicy: Policy = {minimumReleaseAge: 0, exclude: [], referenceTime: 0, ignoreMissingTime: true};

async function readConfig(scope: Scope, key: string, signal: AbortSignal): Promise<unknown> {
	const args: [string, ...string[]] = ['pnpm', 'config', 'get', key, '--json'];
	if (!scope.workspace) {
		args.push('--ignore-workspace');
	}
	return z.unknown().parse(JSON.parse(await runCommand(args, {cwd: scope.directory, signal})));
}

async function pnpmReleaseAgeDefault(scope: Scope, signal: AbortSignal): Promise<number> {
	const reported = await runCommand(['pnpm', '--version'], {cwd: scope.directory, signal});
	const version = valid(reported.trim());
	if (version === null) {
		throw new Error(`Cannot determine the pnpm version: ${reported.trim()}`);
	}
	// pnpm 11 and later default minimumReleaseAge to one day; pnpm 10 defaults to zero.
	return major(version) >= 11 ? 1440 : 0;
}

async function readPolicy(scope: Scope, signal: AbortSignal, fallback: number | undefined): Promise<Policy> {
	const configured = releaseAgeSchema.parse(await readConfig(scope, 'minimumReleaseAge', signal));
	const minimumReleaseAge = configured ?? fallback ?? (await pnpmReleaseAgeDefault(scope, signal));
	if (minimumReleaseAge === 0) {
		return noReleaseAgePolicy;
	}
	const [exclude, ignoreMissingTime, referenceTime] = await Promise.all([
		readConfig(scope, 'minimumReleaseAgeExclude', signal).then((value) => releaseAgeExcludeSchema.parse(value)),
		readConfig(scope, 'minimumReleaseAgeIgnoreMissingTime', signal).then((value) => releaseAgeIgnoreMissingTimeSchema.parse(value)),
		readConfig(scope, 'referenceTime', signal).then((value) => referenceTimeSchema.parse(value)),
	] as const);
	const time = referenceTime === undefined ? Date.now() : Date.parse(referenceTime);
	if (Number.isNaN(time)) {
		throw new Error(`Invalid pnpm referenceTime: ${referenceTime}`);
	}
	return {minimumReleaseAge, exclude, ignoreMissingTime, referenceTime: time};
}

function excludedFromReleaseAge(policy: Policy, name: string, version: string): boolean {
	let result = false;
	for (const pattern of policy.exclude) {
		const negated = pattern.startsWith('!');
		const selector = negated ? pattern.slice(1) : pattern;
		const separator = selector.lastIndexOf('@');
		const packagePattern = separator > 0 ? selector.slice(0, separator) : selector;
		const versions = separator > 0 ? selector.slice(separator + 1) : undefined;
		if (!minimatch(name, packagePattern, {nocomment: true, nonegate: true})) {
			continue;
		}
		if (versions !== undefined && !versions.split('||').some((range) => satisfies(version, range.trim(), {includePrerelease: true}))) {
			continue;
		}
		result = !negated;
	}
	return result;
}

function isMature(policy: Policy, name: string, version: string, metadata: Metadata): boolean {
	if (policy.minimumReleaseAge === 0 || excludedFromReleaseAge(policy, name, version)) {
		return true;
	}
	const published = Date.parse(metadata.time?.[version] ?? '');
	return Number.isNaN(published) ? policy.ignoreMissingTime : policy.referenceTime - published >= policy.minimumReleaseAge * 60_000;
}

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

type Rejection = {readonly status: 'linked' | 'unsupported'; readonly reason: string};

const localLink = /^(file|link|portal|workspace):/;

function rejection(declaration: Declaration): Rejection | undefined {
	if (declaration.section === 'peerDependencies') {
		return {status: 'unsupported', reason: 'Peer dependency compatibility ranges require manual review.'};
	}
	if (localLink.test(declaration.declared)) {
		return {status: 'linked', reason: 'Local package link; not compared against the registry.'};
	}
	if (!packageName.test(declaration.package) || validRange(declaration.declared) === null) {
		return {status: 'unsupported', reason: 'Only registry packages with SemVer declarations are compared.'};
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

async function lookup(scope: Scope, name: string, policy: Policy, signal: AbortSignal): Promise<Metadata> {
	const args: [string, ...string[]] = [scope.manager, 'view', `${name}@latest`, 'versions', 'dist-tags'];
	if (policy.minimumReleaseAge > 0) {
		args.push('time');
	}
	args.push('--json');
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
	metadata: Metadata,
	project: Project,
	config: Config,
	options: DecideOptions,
	policy: Policy,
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
	const available = [latest, ...metadata.versions]
		.flatMap((version) => valid(version) ?? [])
		.filter((version) => gt(version, current) && lte(version, latest))
		.filter((version) => isMature(policy, declaration.package, version, metadata))
		.sort(rcompare);
	if (available.length === 0) {
		return undefined;
	}
	const target = available.find(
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
			reason += isMature(policy, declaration.package, latest, metadata)
				? ` Latest ${latest} requires review${latestDeferred ? `: ${latestDeferred}` : ''}.`
				: ` Latest ${latest} is within the package manager minimum release age.`;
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
	policies: ReadonlyMap<Scope, Policy>,
	report: {findings: Finding[]; problems: Problem[]},
	config: Config,
	options: DecideOptions,
	signal: AbortSignal,
): (() => Promise<void>)[] {
	const lookups = new Map<Scope, Map<string, ReturnType<typeof lookup>>>();
	return projects.flatMap((project) => {
		const lock = locks.get(project.scope);
		const policy = policies.get(project.scope);
		const cache = lookups.get(project.scope) ?? new Map<string, ReturnType<typeof lookup>>();
		lookups.set(project.scope, cache);
		const member = portablePath(project.scope.directory, project.directory);
		return declarations(project).map((declaration) => async () => {
			try {
				const rejected = rejection(declaration);
				if (rejected) {
					report.findings.push({...declaration, ...rejected});
					return;
				}
				if (!lock || !policy) {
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
				const metadata = cache.get(declaration.package) ?? lookup(project.scope, declaration.package, policy, signal);
				cache.set(declaration.package, metadata);
				const finding = decide(declaration, locked.version, await metadata, project, config, options, policy);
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

export type ScanOptions = {
	readonly requireVerification?: boolean;
	/** Applied when pnpm reports no configured minimum release age. */
	readonly defaultMinimumReleaseAge?: number;
};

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
	const policies = new Map<Scope, Policy>();
	const scopes = new Set(
		projects.filter((project) => declarations(project).some((item) => rejection(item) === undefined)).map(({scope}) => scope),
	);
	await Promise.all(
		[...scopes].map(async (scope) => {
			try {
				locks.set(scope, await readLock(scope));
			} catch (error) {
				problems.push({project: scope.path, message: errorMessage(error)});
			}
			try {
				policies.set(
					scope,
					scope.manager === 'pnpm' ? await readPolicy(scope, signal, scanOptions.defaultMinimumReleaseAge) : noReleaseAgePolicy,
				);
			} catch (error) {
				problems.push({project: scope.path, message: errorMessage(error)});
			}
		}),
	);
	const tasks = taskQueue(projects, locks, policies, {findings, problems}, config, options, signal);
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
		projects: projects.map(({path, scope}) => ({
			path,
			manager: scope.manager,
			workspace: scope.path,
			lockfile: scope.lockfile,
			verify: scope.verify === undefined ? null : [...scope.verify],
		})),
		findings,
		problems,
	};
}

export function isUpdate(finding: Finding): finding is Update {
	return finding.status === 'update' && finding.target !== undefined && finding.replacement !== undefined;
}
