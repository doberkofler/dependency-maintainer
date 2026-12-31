import {minimatch} from 'minimatch';
import {gt, lte, major, prerelease, rcompare, satisfies, valid, validRange} from 'semver';
import {z} from 'zod';

import {runCommand} from './command.js';
import {errorMessage, type Config} from './config.js';
import {readLock, type Lock} from './lockfile.js';
import {
	catalogReference,
	portablePath,
	problem,
	sections,
	type Inventory,
	type Problem,
	type Project,
	type Scope,
	type Section,
} from './project.js';

type Declaration = {
	readonly id: string;
	readonly project: string;
	readonly section: Section;
	readonly package: string;
	readonly declared: string;
};
type DeclaredPeer = {readonly declaration: Declaration; readonly project: Project};
type State = 'update' | 'manual' | 'blocked' | 'deferred' | 'linked' | 'unsupported' | 'acknowledged';
export type PeerBlocker = {
	readonly package: string;
	readonly version: string;
	readonly range: string;
	readonly source: 'installed' | 'candidate';
	readonly resolution?: string;
};
export type Finding = Declaration & {
	readonly status: State;
	readonly reason: string;
	readonly current?: string;
	readonly latest?: string;
	readonly target?: string;
	readonly replacement?: string;
	readonly peerBlockers?: readonly PeerBlocker[];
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
		readonly verifySource?: Scope['verifySource'];
		readonly verifyWarning?: string | null;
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
const peerMapSchema = z.record(z.string(), z.string());
const peerSchema = z.union([
	peerMapSchema,
	z.array(z.unknown()).transform((entries) => {
		const [first] = entries;
		return first !== undefined && typeof first === 'object' && first !== null ? peerMapSchema.parse(first) : {};
	}),
]);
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
	if (localLink.test(declaration.declared)) {
		return {status: 'linked', reason: 'Local package link; not compared against the registry.'};
	}
	if (!packageName.test(declaration.package) || validRange(declaration.declared) === null) {
		return {status: 'unsupported', reason: 'Only registry packages with SemVer declarations are compared.'};
	}
	return undefined;
}

function applyAcknowledgement(
	config: Config,
	declaration: Declaration,
	rejected: Rejection,
): Rejection | {readonly status: 'acknowledged'; readonly reason: string} {
	if (rejected.status !== 'unsupported') {
		return rejected;
	}
	const rule = config.acknowledge.findLast(
		(item) =>
			item.package === declaration.package &&
			item.declared === declaration.declared &&
			(item.project === undefined || item.project === declaration.project),
	);
	return rule === undefined ? rejected : {status: 'acknowledged', reason: rule.reason};
}

function isStableRelease(current: string, target: string): boolean {
	return !prerelease(current) && !prerelease(target);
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

async function readPeerDependencies(
	scope: Scope,
	name: string,
	version: string,
	signal: AbortSignal,
): Promise<Readonly<Record<string, string>>> {
	const args: [string, ...string[]] = [scope.manager, 'view', `${name}@${version}`, 'peerDependencies', '--json'];
	if (scope.manager === 'npm') {
		args.push('--fetch-retries=0');
	} else if (!scope.workspace) {
		args.push('--ignore-workspace');
	}
	const text = (await runCommand(args, {cwd: scope.directory, signal})).trim();
	return text.length === 0 ? {} : peerSchema.parse(JSON.parse(text));
}

type DecideOptions = {readonly requireVerification: boolean};
type Availability = {
	readonly latest: string;
	readonly latestDeferred: string | undefined;
	readonly versions: readonly string[];
};
type Installed = {
	readonly declaration: Declaration;
	readonly project: Project;
	readonly current: string;
	readonly metadata: Metadata;
	readonly availability: Availability | undefined;
};

function deferReason(config: Config, project: Project, declaration: Declaration, version: string): string | undefined {
	return config.defer.find(
		(rule) =>
			rule.package === declaration.package &&
			(rule.project === undefined || rule.project === project.path) &&
			satisfies(version, rule.to, {includePrerelease: true}),
	)?.reason;
}

function availability(
	declaration: Declaration,
	current: string,
	metadata: Metadata,
	project: Project,
	config: Config,
	policy: Policy,
): Availability | undefined {
	const latest = valid(metadata['dist-tags'].latest);
	if (!latest) {
		throw new Error('Registry latest tag is not a SemVer release.');
	}
	if (!gt(latest, current)) {
		return undefined;
	}
	const versions = [latest, ...metadata.versions]
		.flatMap((version) => valid(version) ?? [])
		.filter((version) => gt(version, current) && lte(version, latest))
		.filter((version) => isMature(policy, declaration.package, version, metadata))
		.sort(rcompare);
	return {latest, latestDeferred: deferReason(config, project, declaration, latest), versions};
}

function pickTarget(
	declaration: Declaration,
	current: string,
	versions: readonly string[],
	project: Project,
	config: Config,
): {target: string; replacement: string} | undefined {
	for (const version of versions) {
		const replacement = replacementFor(declaration.declared, version);
		if (
			isStableRelease(current, version) &&
			replacement !== undefined &&
			deferReason(config, project, declaration, version) === undefined
		) {
			return {target: version, replacement};
		}
	}
	return undefined;
}

function targetReason(
	declaration: Declaration,
	replacement: string,
	target: string,
	available: Availability,
	metadata: Metadata,
	policy: Policy,
): string {
	let reason = replacement === declaration.declared ? 'Lockfile refresh only.' : 'Update the declaration and lockfile.';
	if (target !== available.latest) {
		reason += isMature(policy, declaration.package, available.latest, metadata)
			? ` Latest ${available.latest} requires review${available.latestDeferred ? `: ${available.latestDeferred}` : ''}.`
			: ` Latest ${available.latest} is within the package manager minimum release age.`;
	}
	return reason;
}

function occurrences(project: Project, name: string): number {
	return sections.filter((section) => section !== 'peerDependencies').filter((section) => Object.hasOwn(project.manifest[section], name))
		.length;
}

function decide(
	declaration: Declaration,
	current: string,
	metadata: Metadata,
	project: Project,
	config: Config,
	options: DecideOptions,
	policy: Policy,
	available: Availability,
): Finding | undefined {
	const {latest} = available;
	if (available.versions.length === 0) {
		return undefined;
	}
	const result = {...declaration, current, latest};
	const chosen = pickTarget(declaration, current, available.versions, project, config);
	if (
		chosen !== undefined &&
		(project.scope.verify !== undefined || !options.requireVerification) &&
		occurrences(project, declaration.package) === 1
	) {
		return {
			...result,
			status: 'update',
			target: chosen.target,
			replacement: chosen.replacement,
			reason: targetReason(declaration, chosen.replacement, chosen.target, available, metadata, policy),
		};
	}
	if (chosen !== undefined) {
		const reason =
			occurrences(project, declaration.package) > 1
				? 'Declared in multiple install sections.'
				: options.requireVerification
					? 'Configure verification before applying updates.'
					: 'Unsupported declaration change.';
		return {...result, status: 'manual', target: chosen.target, reason};
	}
	return available.latestDeferred !== undefined
		? {...result, status: 'deferred', reason: available.latestDeferred}
		: {...result, status: 'manual', reason: 'Prerelease target or unsupported declaration change.'};
}

type PeerReader = (scope: Scope, name: string, version: string) => Promise<Readonly<Record<string, string>>>;

function peerReader(signal: AbortSignal): PeerReader {
	const cache = new Map<Scope, Map<string, Promise<Readonly<Record<string, string>>>>>();
	return (scope, name, version) => {
		const entries = cache.get(scope) ?? new Map<string, Promise<Readonly<Record<string, string>>>>();
		cache.set(scope, entries);
		const key = `${name}@${version}`;
		const existing = entries.get(key);
		if (existing) {
			return existing;
		}
		const pending = readPeerDependencies(scope, name, version, signal);
		entries.set(key, pending);
		return pending;
	};
}

function providerFor(records: readonly Installed[], project: Project, name: string): Installed | undefined {
	const local = records.filter((record) => record.project.path === project.path && record.declaration.package === name);
	if (local.length > 0) {
		return local[0];
	}
	const workspace = records.filter((record) => record.project.scope === project.scope && record.declaration.package === name);
	const versions = new Set(workspace.map((record) => record.current));
	return workspace.length > 0 && versions.size === 1 ? workspace[0] : undefined;
}

function providersFor(records: readonly Installed[], project: Project): Installed[] {
	const providers = new Map<string, Installed>();
	for (const record of records) {
		const name = record.declaration.package;
		if (!providers.has(name)) {
			const provider = providerFor(records, project, name);
			if (provider) {
				providers.set(name, provider);
			}
		}
	}
	return [...providers.values()];
}

function peerRangeAllows(version: string, range: string): boolean {
	return validRange(range) !== null && satisfies(version, range, {includePrerelease: true});
}

async function findPeerBlockers(
	records: readonly Installed[],
	project: Project,
	reader: PeerReader,
	name: string,
	candidate: string,
): Promise<PeerBlocker[]> {
	const blockers: PeerBlocker[] = [];
	for (const provider of providersFor(records, project)) {
		if (provider.declaration.package === name) {
			continue;
		}
		const peers = await reader(provider.project.scope, provider.declaration.package, provider.current);
		const range = peers[name];
		if (range !== undefined && !peerRangeAllows(candidate, range)) {
			blockers.push({package: provider.declaration.package, version: provider.current, range, source: 'installed'});
		}
	}
	const candidatePeers = await reader(project.scope, name, candidate);
	for (const [peer, range] of Object.entries(candidatePeers)) {
		if (peer === name) {
			continue;
		}
		const provider = providerFor(records, project, peer);
		if (provider !== undefined && !peerRangeAllows(provider.current, range)) {
			blockers.push({package: peer, version: provider.current, range, source: 'candidate'});
		}
	}
	return blockers;
}

function potentialTarget(record: Installed, config: Config): {target: string; replacement: string} | undefined {
	return record.availability === undefined
		? undefined
		: pickTarget(record.declaration, record.current, record.availability.versions, record.project, config);
}

async function targetIsCompatible(
	records: readonly Installed[],
	project: Project,
	reader: PeerReader,
	name: string,
	candidate: string,
	other: Installed,
	otherTarget: string,
): Promise<boolean> {
	const providers = new Map(providersFor(records, project).map((provider) => [provider.declaration.package, provider]));
	const versionFor = (peer: string): string | undefined => {
		if (peer === name) {
			return candidate;
		}
		if (peer === other.declaration.package) {
			return otherTarget;
		}
		return providers.get(peer)?.current;
	};
	for (const [owner, version] of [
		[name, candidate],
		[other.declaration.package, otherTarget],
	] as const) {
		const peers = await reader(project.scope, owner, version);
		for (const [peer, range] of Object.entries(peers)) {
			const actual = peer === owner ? version : versionFor(peer);
			if (peer !== owner && actual !== undefined && !peerRangeAllows(actual, range)) {
				return false;
			}
		}
	}
	for (const provider of providers.values()) {
		const providerName = provider.declaration.package;
		if (providerName === name || providerName === other.declaration.package) {
			continue;
		}
		const peers = await reader(project.scope, providerName, provider.current);
		for (const updated of [name, other.declaration.package]) {
			const range = peers[updated];
			const actual = versionFor(updated);
			if (range !== undefined && actual !== undefined && !peerRangeAllows(actual, range)) {
				return false;
			}
		}
	}
	return true;
}

async function blockerResolution(
	blocker: PeerBlocker,
	records: readonly Installed[],
	project: Project,
	reader: PeerReader,
	config: Config,
	name: string,
	candidate: string,
): Promise<string | undefined> {
	const blocking = providerFor(records, project, blocker.package);
	if (!blocking) {
		return undefined;
	}
	const target = potentialTarget(blocking, config);
	if (!target) {
		return undefined;
	}
	return (await targetIsCompatible(records, project, reader, name, candidate, blocking, target.target))
		? `Update ${blocking.declaration.package} to ${target.target} in the same change.`
		: undefined;
}

function blockerMessage(blockers: readonly PeerBlocker[], name: string, candidate: string): string {
	const details = blockers.map((blocker) =>
		blocker.source === 'installed'
			? `${blocker.package}@${blocker.version} requires ${name} ${blocker.range}`
			: `${name}@${candidate} requires ${blocker.package} ${blocker.range}, but ${blocker.package}@${blocker.version} is installed`,
	);
	const resolutions = [...new Set(blockers.flatMap((blocker) => (blocker.resolution === undefined ? [] : [blocker.resolution])))];
	return `Blocked by ${details.join('; ')}.${resolutions.length > 0 ? ` ${resolutions.join(' ')}` : ''}`;
}

function applyDeclaredPeerChecks(peers: readonly DeclaredPeer[], installed: readonly Installed[], findings: Finding[]): void {
	for (const {declaration, project} of peers) {
		const provider = providerFor(installed, project, declaration.package);
		if (provider === undefined || peerRangeAllows(provider.current, declaration.declared)) {
			continue;
		}
		findings.push({
			...declaration,
			status: 'manual',
			reason: `Locked ${declaration.package}@${provider.current} does not satisfy the declared peer range ${declaration.declared}.`,
		});
	}
}

function peerCandidate(finding: Finding): string | undefined {
	if ((finding.status !== 'update' && finding.status !== 'manual') || finding.current === undefined) {
		return undefined;
	}
	const candidate = finding.target ?? finding.latest;
	return candidate !== undefined && valid(candidate) !== null && gt(candidate, finding.current) ? candidate : undefined;
}

async function applyPeerChecks(
	installed: readonly Installed[],
	report: {findings: Finding[]; problems: Problem[]},
	config: Config,
	options: DecideOptions,
	policies: ReadonlyMap<Scope, Policy>,
	signal: AbortSignal,
): Promise<void> {
	const byId = new Map(installed.map((record) => [record.declaration.id, record]));
	const byScope = new Map<Scope, Installed[]>();
	for (const record of installed) {
		const records = byScope.get(record.project.scope) ?? [];
		records.push(record);
		byScope.set(record.project.scope, records);
	}
	const reader = peerReader(signal);
	const tasks = report.findings.flatMap((finding, index) => {
		const initial = peerCandidate(finding);
		const record = byId.get(finding.id);
		if (initial === undefined || record === undefined) {
			return [];
		}
		return [
			async (): Promise<void> => {
				try {
					const records = byScope.get(record.project.scope) ?? [];
					const others = providersFor(records, record.project).filter((provider) => provider.declaration.package !== finding.package);
					if (others.length === 0) {
						return;
					}
					const blockers = await findPeerBlockers(records, record.project, reader, finding.package, initial);
					if (blockers.length === 0) {
						return;
					}
					let fallback: {target: string; replacement: string} | undefined;
					if (record.availability !== undefined) {
						for (const version of record.availability.versions) {
							if (version === initial) {
								continue;
							}
							const replacement = replacementFor(finding.declared, version);
							if (
								isStableRelease(record.current, version) &&
								replacement !== undefined &&
								deferReason(config, record.project, record.declaration, version) === undefined &&
								(await findPeerBlockers(records, record.project, reader, finding.package, version)).length === 0
							) {
								fallback = {target: version, replacement};
								break;
							}
						}
					}
					if (fallback !== undefined && record.availability !== undefined) {
						const canUpdate =
							(record.project.scope.verify !== undefined || !options.requireVerification) &&
							occurrences(record.project, finding.package) === 1;
						report.findings[index] = {
							...finding,
							status: canUpdate ? 'update' : 'manual',
							target: fallback.target,
							replacement: fallback.replacement,
							reason: `${targetReason(record.declaration, fallback.replacement, fallback.target, record.availability, record.metadata, policies.get(record.project.scope) ?? noReleaseAgePolicy)} ${blockerMessage(blockers, finding.package, initial)} Selected ${fallback.target} instead.`,
						};
						return;
					}
					const resolved: PeerBlocker[] = [];
					for (const blocker of blockers) {
						const resolution = await blockerResolution(blocker, records, record.project, reader, config, finding.package, initial);
						resolved.push(resolution === undefined ? blocker : {...blocker, resolution});
					}
					const reason = blockerMessage(resolved, finding.package, initial);
					report.findings[index] = {
						...finding,
						status: 'blocked',
						reason,
						peerBlockers: resolved,
						...(finding.target === undefined ? {target: initial} : {}),
					};
				} catch (error) {
					signal.throwIfAborted();
					report.problems.push(
						problem({
							project: finding.project,
							code: 'peer-check-failed',
							message: `${finding.package}: Peer dependency check failed: ${errorMessage(error)}`,
							suggestion: 'Review peer dependency requirements or retry the scan.',
						}),
					);
					if (finding.status === 'update') {
						report.findings[index] = {
							...finding,
							status: 'manual',
							reason: 'Peer dependency compatibility could not be determined.',
						};
					}
				}
			},
		];
	});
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
			throw new Error(`Peer check worker failed: ${errorMessage(result.reason)}`, {cause: result.reason});
		}
	}
}

function taskQueue(
	projects: readonly Project[],
	locks: ReadonlyMap<Scope, Lock>,
	policies: ReadonlyMap<Scope, Policy>,
	report: {findings: Finding[]; problems: Problem[]},
	installed: Installed[],
	peers: DeclaredPeer[],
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
					report.findings.push({...declaration, ...applyAcknowledgement(config, declaration, rejected)});
					return;
				}
				if (declaration.section === 'peerDependencies') {
					peers.push({declaration, project});
					return;
				}
				if (!lock || !policy) {
					return;
				}
				const reference = catalogReference(project, declaration.section, declaration.package);
				const expectedSpecifier = reference?.reference ?? declaration.declared;
				const locked = lock(member, declaration.section, declaration.package);
				if (!locked || locked.specifier !== expectedSpecifier) {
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
				const metadataPromise = cache.get(declaration.package) ?? lookup(project.scope, declaration.package, policy, signal);
				cache.set(declaration.package, metadataPromise);
				const metadata = await metadataPromise;
				const available = availability(declaration, locked.version, metadata, project, config, policy);
				installed.push({declaration, project, current: locked.version, metadata, availability: available});
				const finding =
					available === undefined ? undefined : decide(declaration, locked.version, metadata, project, config, options, policy, available);
				if (finding) {
					report.findings.push(finding);
				}
			} catch (error) {
				signal.throwIfAborted();
				report.problems.push(
					problem({
						project: project.path,
						code: 'package-scan-failed',
						message: `${declaration.package}: ${errorMessage(error)}`,
						suggestion: 'Check the package registry and lockfile, or exclude an unrelated fixture directory.',
					}),
				);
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
	const installed: Installed[] = [];
	const peers: DeclaredPeer[] = [];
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
				problems.push(
					problem({
						project: scope.path,
						code: 'scan-lockfile',
						message: errorMessage(error),
						suggestion: 'Repair or regenerate the lockfile, or exclude an unrelated fixture directory.',
					}),
				);
			}
			try {
				policies.set(
					scope,
					scope.manager === 'pnpm' ? await readPolicy(scope, signal, scanOptions.defaultMinimumReleaseAge) : noReleaseAgePolicy,
				);
			} catch (error) {
				problems.push(
					problem({
						project: scope.path,
						code: 'scan-policy',
						message: errorMessage(error),
						suggestion: 'Correct the package manager policy configuration and refresh.',
					}),
				);
			}
		}),
	);
	const tasks = taskQueue(projects, locks, policies, {findings, problems}, installed, peers, config, options, signal);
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
	applyDeclaredPeerChecks(peers, installed, findings);
	await applyPeerChecks(installed, {findings, problems}, config, options, policies, signal);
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
			...(scope.verifySource === undefined ? {} : {verifySource: scope.verifySource}),
			...(scope.verifyWarning === undefined ? {} : {verifyWarning: scope.verifyWarning}),
		})),
		findings,
		problems,
	};
}

export function isUpdate(finding: Finding): finding is Update {
	return finding.status === 'update' && finding.target !== undefined && finding.replacement !== undefined;
}
