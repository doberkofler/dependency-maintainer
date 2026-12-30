import {join} from 'node:path';

import {syncCheckout} from './checkout.js';
import {errorMessage} from './config.js';
import {type FleetConfig, checkoutDirectory, localRepositoryPath, scanConfigFor, selectedByFleetConfig} from './fleetConfig.js';
import {listRepositories, repositoryMetadata, type Repository, type RepositoryMetadata} from './github.js';
import {discover, type Manager, type Problem} from './project.js';
import {scan, type Finding} from './scan.js';

export type FleetStatus = 'updates' | 'review' | 'deferred' | 'clean' | 'unsupported' | 'skipped' | 'error';

export type FleetTotals = {
	readonly projects: number;
	readonly outdated: number;
	readonly eligible: number;
	readonly review: number;
	readonly deferred: number;
	readonly linked: number;
	readonly unsupported: number;
	readonly problems: number;
};

export type FleetProject = {
	readonly path: string;
	readonly manager: Manager;
	readonly workspace: string;
	readonly lockfile: string | null;
	readonly verify: readonly string[] | null;
};

export type FleetRepository = {
	readonly name: string;
	readonly url: string;
	readonly localPath: string | null;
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
	readonly onProgress?: (event: FleetEvent) => void;
};

const emptyTotals: FleetTotals = {projects: 0, outdated: 0, eligible: 0, review: 0, deferred: 0, linked: 0, unsupported: 0, problems: 0};

function totals(projects: number, findings: readonly Finding[], problems: number): FleetTotals {
	const outdated = findings.filter((finding) => finding.status !== 'linked' && finding.status !== 'unsupported').length;
	return {
		projects,
		outdated,
		eligible: findings.filter((finding) => finding.status === 'update').length,
		review: findings.filter((finding) => finding.status === 'manual').length,
		deferred: findings.filter((finding) => finding.status === 'deferred').length,
		linked: findings.filter((finding) => finding.status === 'linked').length,
		unsupported: findings.filter((finding) => finding.status === 'unsupported').length,
		problems,
	};
}

function skipReason(repository: Repository, config: FleetConfig['repositories']): string | null {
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

function base(
	repository: Repository,
	localPath: string | null,
): Omit<FleetRepository, 'status' | 'reason' | 'totals' | 'projects' | 'findings' | 'problems' | 'warnings'> {
	return {
		name: repository.name,
		url: repository.url,
		localPath,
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

async function inspect(repository: Repository, options: FleetRun): Promise<FleetRepository> {
	options.onProgress?.({type: 'checkout', name: repository.name});
	const directory = join(checkoutDirectory(options.root, options.config.checkout), repository.name);
	const localPath = localRepositoryPath(options.root, options.config, repository.name);
	const scanConfig = scanConfigFor(options.config, repository.name);
	try {
		const [metadata, checkout] = await Promise.all([
			repositoryMetadata({
				apiUrl: options.apiUrl,
				token: options.token,
				signal: options.signal,
				fullName: repository.fullName,
				branch: repository.defaultBranch,
			}),
			syncCheckout({repository, directory, token: options.token, signal: options.signal}),
		]);
		options.onProgress?.({type: 'scan', name: repository.name});
		const inventory = await discover(checkout.directory, scanConfig);
		const report = await scan(inventory, undefined, scanConfig, options.signal, {
			requireVerification: false,
			...(options.defaultMinimumReleaseAge === undefined ? {} : {defaultMinimumReleaseAge: options.defaultMinimumReleaseAge}),
		});
		const problems = report.problems;
		const summary = totals(inventory.projects.length, report.findings, problems.length);
		const status: FleetStatus =
			problems.length > 0
				? 'error'
				: inventory.projects.length === 0
					? 'unsupported'
					: summary.eligible > 0
						? 'updates'
						: summary.review > 0 || summary.unsupported > 0
							? 'review'
							: summary.deferred > 0
								? 'deferred'
								: 'clean';
		return {
			...base(repository, localPath),
			commit: checkout.commit,
			...metadata.metadata,
			status,
			reason:
				status === 'error'
					? (problems[0]?.message ?? 'Scan incomplete.')
					: status === 'unsupported'
						? 'No supported npm/pnpm project.'
						: null,
			totals: summary,
			projects: inventory.projects.map(({path, scope}) => ({
				path,
				manager: scope.manager,
				workspace: scope.path,
				lockfile: scope.lockfile,
				verify: scope.verify === undefined ? null : [...scope.verify],
			})),
			findings: report.findings,
			problems,
			warnings: metadata.warnings,
		};
	} catch (error) {
		options.signal.throwIfAborted();
		const message = errorMessage(error);
		return {
			...base(repository, localPath),
			status: 'error',
			reason: message,
			totals: {...emptyTotals, problems: 1},
			projects: [],
			findings: [],
			problems: [{project: '.', message}],
			warnings: [],
		};
	}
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
	const active: Repository[] = [];
	const skipped: FleetRepository[] = [];
	for (const repository of repositories) {
		const reason = skipReason(repository, options.config.repositories);
		if (reason === null) {
			active.push(repository);
		} else {
			skipped.push({
				...base(repository, localRepositoryPath(options.root, options.config, repository.name)),
				status: 'skipped',
				reason,
				totals: emptyTotals,
				projects: [],
				findings: [],
				problems: [],
				warnings: [],
			});
		}
	}
	options.onProgress?.({type: 'inventory', owner, total: repositories.length, active: active.length});
	const entries = await pool(active, options.config.concurrency, async (repository) => {
		const entry = await inspect(repository, options);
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
	return report.repositories.reduce((count, repository) => count + repository.problems.length, 0);
}

export function fleetAttention(report: FleetReport): readonly FleetRepository[] {
	return report.repositories.filter(
		(repository) => repository.status === 'error' || repository.status === 'review' || repository.checks === 'failure',
	);
}
