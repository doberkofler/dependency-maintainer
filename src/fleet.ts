import {stat} from 'node:fs/promises';

import {withTemporaryCheckout} from './checkout.js';
import {runCommand} from './command.js';
import {errorMessage} from './config.js';
import {type FleetConfig, checkoutDirectory, scanConfigFor, selectedByFleetConfig} from './fleetConfig.js';
import {listRepositories, repositoryMetadata, type Repository, type RepositoryMetadata} from './github.js';
import {blockingProblems, discover, problem, type Problem} from './project.js';
import {scan, type Finding} from './scan.js';
import {
	cleanupManagedWorkingCopy,
	discoverWorkingCopies,
	managedWorkingCopyPath,
	resolveWorkingCopy,
	type ManagedWorkingCopyCleanup,
	type WorkingCopy,
	type WorkingCopyDiscovery,
	type WorkingCopyKind,
} from './workingCopy.js';

export type FleetStatus = 'updates' | 'review' | 'blocked' | 'deferred' | 'clean' | 'unsupported' | 'skipped' | 'error';

export type FleetTotals = {
	readonly projects: number;
	readonly outdated: number;
	readonly eligible: number;
	readonly review: number;
	readonly blocked: number;
	readonly deferred: number;
	readonly linked: number;
	readonly unsupported: number;
	readonly problems: number;
};

export type FleetProject = {
	readonly path: string;
	readonly manager: string | null;
	readonly workspace: string | null;
	readonly lockfile: string | null;
	readonly verify: readonly string[] | null;
	readonly verifySource?: 'configured' | 'verify' | 'ci' | undefined;
	readonly verifyWarning?: string | null | undefined;
	readonly status: 'supported' | 'unsupported';
};

export type FleetRepository = {
	readonly name: string;
	readonly url: string;
	readonly localPath: string | null;
	readonly localKind?: WorkingCopyKind;
	readonly localReady?: boolean;
	readonly localCandidates?: readonly string[];
	readonly cloneUrl?: string;
	readonly private: boolean;
	readonly archived: boolean;
	readonly fork: boolean;
	readonly defaultBranch: string;
	readonly pushedAt: string | null;
	readonly commit: string | null;
	readonly latestRelease: RepositoryMetadata['latestRelease'];
	readonly checks: RepositoryMetadata['checks'];
	readonly deployment: RepositoryMetadata['deployment'];
	readonly status: FleetStatus;
	readonly reason: string | null;
	readonly totals: FleetTotals;
	readonly projects: readonly FleetProject[];
	readonly findings: readonly Finding[];
	readonly problems: readonly Problem[];
	readonly warnings: readonly string[];
};

export type FleetReport = {
	readonly version: 1;
	readonly generatedAt: string;
	readonly owner: string;
	readonly repositories: readonly FleetRepository[];
};

export type FleetEvent =
	| {readonly type: 'inventory'; readonly owner: string; readonly total: number; readonly active: number}
	| {readonly type: 'checkout' | 'scan' | 'done'; readonly name: string};

export type FleetRun = {
	readonly root: string;
	readonly config: FleetConfig;
	readonly token: string;
	readonly apiUrl: string;
	readonly signal: AbortSignal;
	readonly defaultMinimumReleaseAge?: number;
	/** Scan configured local working copies instead of the checkout cache. */
	readonly useLocalPaths?: boolean;
	/** Require configured verification for update findings, as local update commands do. */
	readonly requireVerification?: boolean;
	/** Pre-indexed local working copies shared across repositories in one run. */
	readonly discovery?: WorkingCopyDiscovery;
	readonly onProgress?: (event: FleetEvent) => void;
};

const emptyTotals: FleetTotals = {
	projects: 0,
	outdated: 0,
	eligible: 0,
	review: 0,
	blocked: 0,
	deferred: 0,
	linked: 0,
	unsupported: 0,
	problems: 0,
};

/** Classifies a repository from its scan results. Blocked repositories have no actionable update or manual review. */
export function repositoryStatus(projects: number, findings: readonly Pick<Finding, 'status'>[], problems: number): FleetStatus {
	if (problems > 0) {
		return 'error';
	}
	if (projects === 0) {
		return 'unsupported';
	}
	if (findings.some(({status}) => status === 'update')) {
		return 'updates';
	}
	if (findings.some(({status}) => status === 'manual' || status === 'unsupported')) {
		return 'review';
	}
	if (findings.some(({status}) => status === 'blocked')) {
		return 'blocked';
	}
	if (findings.some(({status}) => status === 'deferred')) {
		return 'deferred';
	}
	return 'clean';
}

function totals(projects: number, findings: readonly Finding[], problems: number): FleetTotals {
	const outdated = findings.filter((finding) => finding.status !== 'linked' && finding.status !== 'unsupported').length;
	return {
		projects,
		outdated,
		eligible: findings.filter((finding) => finding.status === 'update').length,
		review: findings.filter((finding) => finding.status === 'manual').length,
		blocked: findings.filter((finding) => finding.status === 'blocked').length,
		deferred: findings.filter((finding) => finding.status === 'deferred').length,
		linked: findings.filter((finding) => finding.status === 'linked').length,
		unsupported: findings.filter((finding) => finding.status === 'unsupported').length,
		problems,
	};
}

function base(
	repository: Repository,
	workingCopy: WorkingCopy | null,
): Omit<FleetRepository, 'status' | 'reason' | 'totals' | 'projects' | 'findings' | 'problems' | 'warnings'> {
	return {
		name: repository.name,
		url: repository.url,
		localPath: workingCopy?.path ?? null,
		...(workingCopy === null
			? {}
			: {
					localKind: workingCopy.kind,
					localReady: workingCopy.ready,
					...(workingCopy.candidates === undefined ? {} : {localCandidates: workingCopy.candidates}),
				}),
		cloneUrl: repository.cloneUrl,
		private: repository.private,
		archived: repository.archived,
		fork: repository.fork,
		defaultBranch: repository.defaultBranch,
		pushedAt: repository.pushedAt,
		commit: null,
		latestRelease: null,
		checks: 'none',
		deployment: null,
	};
}

async function readLocalCheckout(
	localPath: string,
	signal: AbortSignal,
): Promise<{readonly directory: string; readonly commit: string | null}> {
	let info;
	try {
		info = await stat(localPath);
	} catch (cause) {
		throw new Error(`Configured local checkout does not exist: ${localPath}`, {cause});
	}
	if (!info.isDirectory()) {
		throw new Error(`Configured local checkout is not a directory: ${localPath}`);
	}
	let commit: string | null = null;
	try {
		const revision = (await runCommand(['git', '-C', localPath, 'rev-parse', 'HEAD'], {cwd: localPath, signal})).trim();
		commit = /^[\da-f]{40}$/u.test(revision) ? revision : null;
	} catch {
		signal.throwIfAborted();
		commit = null;
	}
	return {directory: localPath, commit};
}

function retainedWorkingCopyProblem(
	state: Exclude<ManagedWorkingCopyCleanup, 'missing' | 'removed'>,
	repository: Repository,
	managedPath: string,
	localPath: string,
): Problem {
	const message =
		state === 'dirty'
			? `Managed working copy retains uncommitted changes: ${managedPath}. Local updates use ${localPath}.`
			: state === 'unpushed'
				? `Managed working copy retains commits not pushed to origin/${repository.defaultBranch}: ${managedPath}. Local updates use ${localPath}.`
				: `Could not verify that the managed working copy is clean and pushed: ${managedPath}. Local updates use ${localPath}.`;
	return problem({
		project: '.',
		code: 'working-copy-conflict',
		message,
		suggestion:
			'Commit or discard work in the managed copy and push retained commits, or remove it after verifying that no unique work remains.',
	});
}

async function inspect(repository: Repository, options: FleetRun): Promise<FleetRepository> {
	options.onProgress?.({type: 'checkout', name: repository.name});
	const checkoutParent = checkoutDirectory(options.root, options.config.checkout);
	const scanConfig = scanConfigFor(options.config, repository.name);
	let workingCopy: WorkingCopy | null = null;
	try {
		const discovery = options.discovery ?? (await discoverWorkingCopies(options.root, options.config, options.signal));
		workingCopy = await resolveWorkingCopy(options.root, options.config, repository, options.signal, discovery);
		if (workingCopy.kind === 'duplicate') {
			throw new Error(
				`Duplicate local working copies found: ${(workingCopy.candidates ?? [workingCopy.path]).join(', ')}. Keep one checkout or configure localPaths.`,
			);
		}
		if (options.useLocalPaths && workingCopy.kind === 'configured' && !workingCopy.ready) {
			throw new Error(`Configured local checkout does not exist: ${workingCopy.path}`);
		}
		const workingCopyProblems: Problem[] = [];
		const managedPath = managedWorkingCopyPath(options.root, repository);
		const cleanup = await cleanupManagedWorkingCopy({
			root: options.root,
			config: options.config,
			repository,
			token: options.token,
			signal: options.signal,
		});
		if (workingCopy.kind === 'managed' && workingCopy.ready) {
			if (cleanup === 'removed') {
				workingCopy = {...workingCopy, ready: false};
			}
		} else if (workingCopy.kind !== 'managed' && (cleanup === 'dirty' || cleanup === 'unpushed' || cleanup === 'unverifiable')) {
			workingCopyProblems.push(retainedWorkingCopyProblem(cleanup, repository, managedPath, workingCopy.path));
		}
		const useLocal = (options.useLocalPaths ?? false) && workingCopy.ready;
		const inspectCheckout = async (checkout: {readonly directory: string; readonly commit: string | null}) => {
			options.onProgress?.({type: 'scan', name: repository.name});
			const inventory = await discover(checkout.directory, scanConfig);
			const report = await scan(inventory, undefined, scanConfig, options.signal, {
				requireVerification: options.requireVerification ?? false,
				...(options.defaultMinimumReleaseAge === undefined ? {} : {defaultMinimumReleaseAge: options.defaultMinimumReleaseAge}),
			});
			return {checkout, inventory, report};
		};
		const metadataPromise = repositoryMetadata({
			apiUrl: options.apiUrl,
			token: options.token,
			signal: options.signal,
			fullName: repository.fullName,
			branch: repository.defaultBranch,
		});
		const scanPromise = useLocal
			? readLocalCheckout(workingCopy.path, options.signal).then(inspectCheckout)
			: withTemporaryCheckout({repository, parent: checkoutParent, token: options.token, signal: options.signal}, inspectCheckout);
		const [metadata, scanned] = await Promise.all([metadataPromise, scanPromise]);
		const problems = [...workingCopyProblems, ...scanned.report.problems];
		const blocking = blockingProblems(problems);
		const summary = totals(scanned.inventory.projects.length, scanned.report.findings, blocking.length);
		const status = repositoryStatus(scanned.inventory.projects.length, scanned.report.findings, blocking.length);
		return {
			...base(repository, workingCopy),
			commit: scanned.checkout.commit,
			...metadata.metadata,
			status,
			reason:
				status === 'error'
					? (blocking[0]?.message ?? 'Scan incomplete.')
					: status === 'unsupported'
						? 'No supported npm/pnpm project.'
						: null,
			totals: summary,
			projects: [
				...scanned.inventory.projects.map(({path, scope}) => ({
					path,
					manager: scope.manager,
					workspace: scope.path,
					lockfile: scope.lockfile,
					verify: scope.verify === undefined ? null : [...scope.verify],
					...(scope.verifySource === undefined ? {} : {verifySource: scope.verifySource}),
					...(scope.verifyWarning === undefined ? {} : {verifyWarning: scope.verifyWarning}),
					status: 'supported' as const,
				})),
				...scanned.inventory.unsupported.map(({path, manager}) => ({
					path,
					manager,
					workspace: null,
					lockfile: null,
					verify: null,
					status: 'unsupported' as const,
				})),
			].sort((left, right) => left.path.localeCompare(right.path, 'en')),
			findings: scanned.report.findings,
			problems,
			warnings: metadata.warnings,
		};
	} catch (error) {
		options.signal.throwIfAborted();
		const message = errorMessage(error);
		return {
			...base(repository, workingCopy),
			status: 'error',
			reason: message,
			totals: {...emptyTotals, problems: 1},
			projects: [],
			findings: [],
			problems: [
				{
					project: '.',
					message,
					code: 'discovery-error',
					severity: 'error',
					suggestion: 'Resolve the repository or working-copy error and refresh.',
				},
			],
			warnings: [],
		};
	}
}

/** Scans one repository using the same rules as a fleet scan. */
export async function scanFleetRepository(repository: Repository, options: FleetRun): Promise<FleetRepository> {
	return inspect(repository, options);
}

/** Returns why a fleet configuration omits a repository, or null when it is selected. */
export function fleetRepositorySkipReason(repository: Repository, config: FleetConfig['repositories']): string | null {
	if (repository.disabled && !config.disabled) {
		return 'Repository is disabled.';
	}
	if (repository.archived && !config.archived) {
		return 'Repository is archived.';
	}
	if (repository.fork && !config.forks) {
		return 'Fork skipped.';
	}
	if (!selectedByFleetConfig(repository.name, config)) {
		return 'Excluded by fleet configuration.';
	}
	return null;
}

/** Builds the report entry for a repository that the fleet configuration skips. */
export function skippedFleetRepository(repository: Repository, reason: string, workingCopy: WorkingCopy | null): FleetRepository {
	return {
		...base(repository, workingCopy),
		status: 'skipped',
		reason,
		totals: emptyTotals,
		projects: [],
		findings: [],
		problems: [],
		warnings: [],
	};
}

async function pool<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array<R>(items.length);
	let next = 0;
	async function run(): Promise<void> {
		for (;;) {
			const index = next++;
			const item = items[index];
			if (item === undefined) {
				return;
			}
			results[index] = await worker(item);
		}
	}
	await Promise.all(Array.from({length: Math.min(limit, items.length)}, run));
	return results;
}

/** Inventories every owned repository from GitHub and scans the supported ones. */
export async function runFleet(options: FleetRun): Promise<FleetReport> {
	const {owner, repositories} = await listRepositories({...options, owner: options.config.owner});
	const discovery = await discoverWorkingCopies(options.root, options.config, options.signal);
	const active: Repository[] = [];
	const skipped: FleetRepository[] = [];
	for (const repository of repositories) {
		const reason = fleetRepositorySkipReason(repository, options.config.repositories);
		if (reason === null) {
			active.push(repository);
		} else {
			skipped.push(
				skippedFleetRepository(
					repository,
					reason,
					await resolveWorkingCopy(options.root, options.config, repository, options.signal, discovery),
				),
			);
		}
	}
	options.onProgress?.({type: 'inventory', owner, total: repositories.length, active: active.length});
	const entries = await pool(active, options.config.concurrency, async (repository) => {
		const entry = await inspect(repository, {...options, discovery});
		options.onProgress?.({type: 'done', name: repository.name});
		return entry;
	});
	options.signal.throwIfAborted();
	return {
		version: 1,
		generatedAt: new Date().toISOString(),
		owner,
		repositories: entries.concat(skipped).sort((left, right) => left.name.localeCompare(right.name, 'en')),
	};
}

export function fleetProblems(report: FleetReport): number {
	return report.repositories.reduce((count, repository) => count + blockingProblems(repository.problems).length, 0);
}

export function fleetAttention(report: FleetReport): readonly FleetRepository[] {
	return report.repositories.filter(
		(repository) =>
			repository.status === 'error' || repository.status === 'review' || repository.status === 'blocked' || repository.checks === 'failure',
	);
}
