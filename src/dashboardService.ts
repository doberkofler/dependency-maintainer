import {randomUUID} from 'node:crypto';
import {stripVTControlCharacters} from 'node:util';

import {UpdateFailureError} from './apply.js';
import {authorization} from './checkout.js';
import {type Config, type RepositoryConfig, errorMessage, readRepositoryConfig} from './config.js';
import {
	type DashboardFailureEnvironment,
	type DashboardFailureSelection,
	type DashboardFailureStage,
	type DashboardFailureWorkingCopy,
	type DashboardJobFailure,
} from './dashboardTypes.js';
import {blockingProblems, discover, type Problem} from './project.js';
import {
	addFleetExcludeRules,
	type FleetConfig,
	normalizeExcludePattern,
	removeFleetExcludeRule,
	replaceFleetExcludeRule,
	type RepositoryConfiguration,
	repositoryConfiguration,
	scanConfigFor,
	withFleetExcludeRules,
} from './fleetConfig.js';
import {
	fleetRepositorySkip,
	fleetRepositorySkipReason,
	type FleetRepository,
	scanFleetRepository,
	skippedFleetRepository,
} from './fleet.js';
import {gitReadiness, type GitReadiness} from './gitReadiness.js';
import {listRepositories, type Repository} from './github.js';
import {repositoryChanges, type RepositoryChanges} from './repositoryChanges.js';
import {repositoryRefreshState, type RepositoryRefreshProbe, type RepositoryRefreshProbeOptions} from './repositoryRefresh.js';
import {updateRepository, type RepositoryUpdateResult} from './repositoryUpdate.js';
import {
	discoverWorkingCopies,
	ensureWorkingCopy,
	resolveWorkingCopy,
	type WorkingCopy,
	type WorkingCopyDiscovery,
	type WorkingCopyKind,
} from './workingCopy.js';

export type DashboardJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export type DashboardJobKind = 'refresh' | 'update';
export type DashboardRefreshMode = 'all' | 'changed';

export type DashboardSelection = {
	readonly repository: string;
	readonly id: string;
	readonly target: string;
};

export type DashboardDeferRule = {
	readonly index: number;
	readonly package: string;
	readonly project: string | null;
	readonly to: string;
	readonly reason: string;
};

export type DashboardRepository = {
	readonly name: string;
	readonly url: string;
	readonly localPath: string | null;
	readonly localKind: WorkingCopyKind | null;
	readonly localReady: boolean;
	readonly localCandidates?: readonly string[];
	readonly private: boolean;
	readonly archived: boolean;
	readonly fork: boolean;
	readonly writable: boolean;
	readonly git: GitReadiness | null;
	readonly busy: boolean;
	readonly scannedAt: string | null;
	readonly releasesCheckedAt: string | null;
	readonly report: FleetRepository | null;
	readonly deferRules: readonly DashboardDeferRule[];
	readonly excludeRules: readonly string[];
	readonly globalExcludeRules: readonly string[];
	readonly configuration: RepositoryConfiguration | null;
};

export type DashboardExclusionPreview = {
	readonly repository: string;
	readonly paths: readonly string[];
	readonly current: {readonly projects: number; readonly problems: number};
	readonly projected: {readonly projects: number; readonly problems: number};
	readonly removedProjects: readonly string[];
	readonly remainingProblems: readonly Problem[];
};

export type DashboardJobResult = {
	readonly updated: number;
	readonly changedFiles: readonly {readonly repository: string; readonly path: string}[];
	readonly failures: readonly DashboardJobFailure[];
};

export type DashboardRefreshResult = {
	readonly mode: DashboardRefreshMode;
	readonly checked: number;
	readonly refreshed: number;
	readonly unchanged: number;
	readonly failed: number;
};

export type DashboardJob = {
	readonly id: string;
	readonly kind: DashboardJobKind;
	readonly label: string;
	readonly status: DashboardJobStatus;
	readonly repositoryNames: readonly string[];
	readonly findingIds: readonly string[];
	readonly createdAt: string;
	readonly startedAt: string | null;
	readonly finishedAt: string | null;
	readonly progress: {
		readonly completed: number;
		readonly total: number;
		readonly current: string | null;
		readonly active: readonly string[];
	};
	readonly message: string | null;
	readonly logs: readonly string[];
	readonly logsTruncated: boolean;
	readonly failures: readonly DashboardJobFailure[];
	readonly result: DashboardJobResult | null;
	readonly refresh: DashboardRefreshResult | null;
};

export type DashboardState = {
	readonly version: 1;
	readonly root: string;
	readonly owner: string;
	readonly generatedAt: string;
	readonly repositories: readonly DashboardRepository[];
	readonly jobs: readonly DashboardJob[];
	readonly configPath?: string | null | undefined;
};

export type DashboardDependencies = {
	readonly listRepositories: typeof listRepositories;
	readonly scanRepository: typeof scanFleetRepository;
	readonly ensureWorkingCopy: typeof ensureWorkingCopy;
	readonly updateRepository: typeof updateRepository;
	readonly changes: typeof repositoryChanges;
	readonly refreshState: (options: RepositoryRefreshProbeOptions) => Promise<RepositoryRefreshProbe>;
	readonly readiness: typeof gitReadiness;
};

export type DashboardServiceOptions = {
	readonly root: string;
	readonly config: FleetConfig;
	readonly configPath: string;
	readonly owner?: string;
	readonly token: string;
	readonly apiUrl: string;
	readonly defaultMinimumReleaseAge?: number;
	readonly extraDefer?: readonly Config['defer'][number][];
	readonly signal?: AbortSignal;
	readonly dependencies?: Partial<DashboardDependencies>;
};

type RefreshSpec = {
	readonly kind: 'refresh';
	readonly mode: DashboardRefreshMode;
	repositoryNames: readonly string[];
	readonly label: string;
	/** Reload the GitHub repository inventory before scanning a fleet refresh. */
	readonly reload?: boolean;
};

type UpdateSpec = {
	readonly kind: 'update';
	readonly selections: readonly DashboardSelection[];
	readonly repositoryNames: readonly string[];
	readonly label: string;
};

type JobSpec = RefreshSpec | UpdateSpec;

type JobRecord = {
	readonly id: string;
	readonly kind: DashboardJobKind;
	readonly label: string;
	status: DashboardJobStatus;
	repositoryNames: readonly string[];
	readonly findingIds: readonly string[];
	readonly createdAt: string;
	startedAt: string | null;
	finishedAt: string | null;
	completed: number;
	total: number;
	current: string | null;
	message: string | null;
	readonly logs: string[];
	logsTruncated: boolean;
	readonly failureDetails: DashboardJobFailure[];
	result: DashboardJobResult | null;
	refresh: DashboardRefreshResult | null;
	readonly activeRepositories: Set<string>;
	readonly finishedRepositories: Set<string>;
	readonly spec: JobSpec;
	controller: AbortController | null;
};

type RepositoryState = {
	readonly repository: Repository;
	report: FleetRepository | null;
	scannedAt: string | null;
	releasesCheckedAt: string | null;
	workingCopy: WorkingCopy | null;
	git: GitReadiness | null;
	refreshFingerprint: string | null;
};

export class DashboardError extends Error {
	readonly status: number;

	constructor(message: string, status = 400) {
		super(message);
		this.status = status;
	}
}

const defaults: DashboardDependencies = {
	listRepositories,
	scanRepository: scanFleetRepository,
	ensureWorkingCopy,
	updateRepository,
	changes: repositoryChanges,
	refreshState: repositoryRefreshState,
	readiness: gitReadiness,
};

const HISTORY_LIMIT = 100;
const JOB_LOG_LIMIT = 500;
const MAX_LOG_LINE_LENGTH = 1000;
const FAILURE_DIFF_LIMIT = 40_000;

/** Owns the live repository snapshots, operation queue, and persistent defer rules. */
export class DashboardService {
	private readonly root: string;
	private readonly configPath: string;
	private readonly token: string;
	private readonly apiUrl: string;
	private readonly defaultMinimumReleaseAge: number | undefined;
	private readonly extraDefer: readonly Config['defer'][number][];
	private readonly dependencies: DashboardDependencies;
	private readonly ownerOption: string | undefined;
	private ownerName: string;
	private readonly repositories = new Map<string, RepositoryState>();
	private readonly jobs: JobRecord[] = [];
	private readonly running = new Map<string, {readonly record: JobRecord; readonly promise: Promise<void>}>();
	private readonly listeners = new Set<() => void>();
	private readonly idleWaiters: (() => void)[] = [];
	private readonly lifetime = new AbortController();
	private persistedConfig: FleetConfig;
	private workingCopyDiscovery: WorkingCopyDiscovery | undefined;
	private configOperations: Promise<void> = Promise.resolve();
	private stopping = false;
	private stopPromise: Promise<void> | undefined;
	private reloadingInventory = false;

	constructor(options: DashboardServiceOptions, listed: {readonly owner: string; readonly repositories: readonly Repository[]}) {
		this.root = options.root;
		this.configPath = options.configPath;
		this.token = options.token;
		this.apiUrl = options.apiUrl;
		this.defaultMinimumReleaseAge = options.defaultMinimumReleaseAge;
		this.extraDefer = options.extraDefer ?? [];
		this.dependencies = {...defaults, ...options.dependencies};
		this.persistedConfig = options.config;
		this.ownerOption = options.owner ?? options.config.owner;
		this.ownerName = listed.owner;
		for (const repository of listed.repositories) {
			this.repositories.set(repository.name, {
				repository,
				report: null,
				scannedAt: null,
				releasesCheckedAt: null,
				workingCopy: null,
				git: null,
				refreshFingerprint: null,
			});
		}
	}

	/** Lists GitHub repositories, prepares local mappings, and queues the initial scan. */
	static async create(options: DashboardServiceOptions): Promise<DashboardService> {
		const dependencies = {...defaults, ...options.dependencies};
		const signal = options.signal ?? new AbortController().signal;
		const listed = await dependencies.listRepositories({
			owner: options.owner ?? options.config.owner,
			apiUrl: options.apiUrl,
			token: options.token,
			signal,
		});
		const service = new DashboardService(options, listed);
		if (options.signal !== undefined) {
			service.forwardAbort(options.signal);
		}
		service.workingCopyDiscovery = await discoverWorkingCopies(options.root, options.config, service.lifetime.signal);
		await service.prepareRepositories();
		const active: string[] = [];
		for (const [name, state] of service.repositories) {
			const skip = fleetRepositorySkip(state.repository, service.persistedConfig.repositories);
			if (skip === null) {
				active.push(name);
			} else {
				const configuration = repositoryConfiguration(service.persistedConfig, name, null, {
					skip: {reason: skip.reason, origin: skip.origin},
				});
				state.report = skippedFleetRepository(state.repository, skip.reason, state.workingCopy, configuration);
				state.scannedAt = new Date().toISOString();
			}
		}
		if (!options.signal?.aborted) {
			service.enqueue({kind: 'refresh', mode: 'all', repositoryNames: active, label: 'Initial refresh'});
		}
		return service;
	}

	private forwardAbort(signal: AbortSignal): void {
		const abort = (): void => {
			void this.stop();
		};
		if (signal.aborted) {
			abort();
		} else {
			signal.addEventListener('abort', abort, {once: true});
		}
	}

	private workingCopyIndex(): WorkingCopyDiscovery {
		if (this.workingCopyDiscovery === undefined) {
			throw new Error('Working copy discovery has not been initialized.');
		}
		return this.workingCopyDiscovery;
	}

	private async resolveRepositoryWorkingCopy(repository: Repository, signal: AbortSignal): Promise<WorkingCopy> {
		return resolveWorkingCopy(this.root, this.persistedConfig, repository, signal, this.workingCopyIndex());
	}

	private async prepareRepositories(): Promise<void> {
		await Promise.all(
			[...this.repositories.values()].map(async (state) => {
				state.workingCopy = await this.resolveRepositoryWorkingCopy(state.repository, this.lifetime.signal);
			}),
		);
	}

	private effectiveConfig(): FleetConfig {
		if (this.extraDefer.length === 0) {
			return this.persistedConfig;
		}
		return {
			...this.persistedConfig,
			scan: {...this.persistedConfig.scan, defer: [...this.persistedConfig.scan.defer, ...this.extraDefer]},
		};
	}

	private async configForWorkingCopy(repository: string, workingCopy: WorkingCopy): Promise<Config> {
		const local: RepositoryConfig | null = workingCopy.ready ? await readRepositoryConfig(workingCopy.path) : null;
		return scanConfigFor(this.effectiveConfig(), repository, local);
	}

	private isRepositorySkipped(state: RepositoryState): boolean {
		return fleetRepositorySkipReason(state.repository, this.persistedConfig.repositories) !== null || state.report?.status === 'skipped';
	}

	private requireRepository(name: string): RepositoryState {
		const state = this.repositories.get(name);
		if (!state) {
			throw new DashboardError(`Unknown repository: ${name}.`, 404);
		}
		return state;
	}

	private isBusy(name: string): boolean {
		return this.jobs.some((job) => {
			if (!job.repositoryNames.includes(name)) {
				return false;
			}
			if (job.status === 'queued') {
				return true;
			}
			if (job.status !== 'running') {
				return false;
			}
			if (job.kind === 'update') {
				return true;
			}
			return !job.finishedRepositories.has(name);
		});
	}

	private cloneFailure(failure: DashboardJobFailure): DashboardJobFailure {
		return {
			...failure,
			logs: [...failure.logs],
			selections: failure.selections.map((selection) => ({...selection})),
			workingCopy:
				failure.workingCopy === null
					? null
					: {
							...failure.workingCopy,
							git: failure.workingCopy.git === null ? null : {...failure.workingCopy.git},
							files: [...failure.workingCopy.files],
						},
			environment: {...failure.environment},
		};
	}

	private snapshotJob(record: JobRecord): DashboardJob {
		return {
			id: record.id,
			kind: record.kind,
			label: record.label,
			status: record.status,
			repositoryNames: [...record.repositoryNames],
			findingIds: [...record.findingIds],
			createdAt: record.createdAt,
			startedAt: record.startedAt,
			finishedAt: record.finishedAt,
			progress: {
				completed: record.completed,
				total: record.total,
				current: record.current,
				active: [...record.activeRepositories].sort((left, right) => left.localeCompare(right, 'en')),
			},
			message: record.message,
			logs: [...record.logs],
			logsTruncated: record.logsTruncated,
			failures: record.failureDetails.map((failure) => this.cloneFailure(failure)),
			result:
				record.result === null
					? null
					: {
							updated: record.result.updated,
							changedFiles: record.result.changedFiles.map((file) => ({...file})),
							failures: record.result.failures.map((failure) => this.cloneFailure(failure)),
						},
			refresh: record.refresh === null ? null : {...record.refresh},
		};
	}

	private snapshotRepository(state: RepositoryState): DashboardRepository {
		const name = state.repository.name;
		const workingCopy = state.workingCopy;
		const override = this.persistedConfig.repositories.scanOverrides[name];
		const deferRules = (override?.defer ?? []).map((rule, index) => ({
			index,
			package: rule.package,
			project: rule.project ?? null,
			to: rule.to,
			reason: rule.reason,
		}));
		const excludeRules = [...(override?.exclude ?? [])];
		const skipped = state.report?.status === 'skipped';
		return {
			name,
			url: state.repository.url,
			localPath: workingCopy?.path ?? null,
			localKind: workingCopy?.kind ?? null,
			localReady: workingCopy?.ready ?? false,
			...(workingCopy?.candidates === undefined ? {} : {localCandidates: workingCopy.candidates}),
			private: state.repository.private,
			archived: state.repository.archived,
			fork: state.repository.fork,
			writable: !skipped && workingCopy !== null && (workingCopy.ready || workingCopy.kind === 'managed'),
			git: state.git,
			busy: this.isBusy(name),
			scannedAt: state.scannedAt,
			releasesCheckedAt: state.releasesCheckedAt,
			report: state.report,
			deferRules,
			excludeRules,
			globalExcludeRules: [...this.persistedConfig.scan.exclude],
			configuration: state.report?.configuration ?? null,
		};
	}

	/** Returns a detached snapshot suitable for JSON serialization. */
	snapshot(): DashboardState {
		return {
			version: 1,
			root: this.root,
			owner: this.ownerName,
			generatedAt: new Date().toISOString(),
			configPath: this.configPath,
			repositories: [...this.repositories.values()].map((state) => this.snapshotRepository(state)),
			jobs: [...this.jobs].reverse().map((record) => this.snapshotJob(record)),
		};
	}

	/** Registers a change listener and returns its unsubscribe callback. */
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private emit(): void {
		for (const listener of this.listeners) {
			listener();
		}
	}

	private enqueue(spec: JobSpec): DashboardJob {
		const now = new Date().toISOString();
		const findingIds = spec.kind === 'update' ? spec.selections.map((selection) => selection.id) : [];
		const record: JobRecord = {
			id: randomUUID(),
			kind: spec.kind,
			label: spec.label,
			status: 'queued',
			repositoryNames: [...spec.repositoryNames],
			findingIds,
			createdAt: now,
			startedAt: null,
			finishedAt: null,
			completed: 0,
			total: spec.repositoryNames.length,
			current: null,
			message: null,
			logs: [],
			logsTruncated: false,
			failureDetails: [],
			result: null,
			refresh: null,
			activeRepositories: new Set<string>(),
			finishedRepositories: new Set<string>(),
			spec,
			controller: null,
		};
		this.jobs.push(record);
		this.trimHistory();
		this.emit();
		this.pump();
		return this.snapshotJob(record);
	}

	private trimHistory(): void {
		while (this.jobs.length > HISTORY_LIMIT) {
			const index = this.jobs.findIndex((job) => job.status !== 'queued' && job.status !== 'running');
			if (index === -1) {
				return;
			}
			this.jobs.splice(index, 1);
		}
	}

	private static isReloadJob(record: Pick<JobRecord, 'spec'>): boolean {
		return record.spec.kind === 'refresh' && record.spec.reload === true;
	}

	private pump(): void {
		if (this.stopping) {
			this.resolveIdleIfReady();
			return;
		}
		const limit = this.persistedConfig.concurrency;
		while (this.running.size < limit) {
			if (this.reloadingInventory) {
				break;
			}
			const busyNames = new Set(
				[...this.running.values()].flatMap(({record}) =>
					record.kind === 'refresh'
						? record.repositoryNames.filter((name) => !record.finishedRepositories.has(name))
						: record.repositoryNames,
				),
			);
			const reloadIndex = this.jobs.findIndex((job) => job.status === 'queued' && DashboardService.isReloadJob(job));
			let record: JobRecord | undefined;
			for (const [index, job] of this.jobs.entries()) {
				if (reloadIndex !== -1 && index > reloadIndex) {
					break;
				}
				if (job.status === 'queued' && job.repositoryNames.every((name) => !busyNames.has(name))) {
					record = job;
					break;
				}
			}
			if (!record) {
				break;
			}
			if (DashboardService.isReloadJob(record)) {
				if (this.running.size > 0) {
					break;
				}
				this.startJob(record);
				break;
			}
			this.startJob(record);
		}
		this.resolveIdleIfReady();
	}

	private resolveIdleIfReady(): void {
		if (this.running.size === 0 && !this.jobs.some((job) => job.status === 'queued')) {
			for (const waiter of this.idleWaiters.splice(0)) {
				waiter();
			}
		}
	}

	private startJob(record: JobRecord): void {
		const controller = new AbortController();
		record.controller = controller;
		record.status = 'running';
		record.startedAt = new Date().toISOString();
		record.current = record.repositoryNames[0] ?? null;
		record.message = 'Starting...';
		const promise = this.executeJob(record, controller.signal);
		this.running.set(record.id, {record, promise});
		this.emit();
		void promise.then(() => {
			this.finishJob(record);
		});
	}

	private finishJob(record: JobRecord): void {
		record.finishedAt ??= new Date().toISOString();
		record.current = null;
		record.activeRepositories.clear();
		record.controller = null;
		this.running.delete(record.id);
		this.emit();
		this.pump();
		this.resolveIdleIfReady();
	}

	private async executeJob(record: JobRecord, signal: AbortSignal): Promise<void> {
		try {
			if (record.spec.kind === 'refresh') {
				await this.executeRefresh(record, record.spec, signal);
			} else {
				await this.executeUpdate(record, record.spec, signal);
			}
			signal.throwIfAborted();
			if (record.status === 'running') {
				record.status = 'succeeded';
				record.message ??= 'Completed.';
			}
		} catch (error) {
			if (signal.aborted) {
				record.status = 'cancelled';
				record.message = 'Cancelled.';
			} else {
				record.status = 'failed';
				record.message = errorMessage(error);
				const repository =
					record.repositoryNames.length === 1 ? (record.repositoryNames[0] ?? 'fleet') : (record.repositoryNames[0] ?? 'fleet');
				record.failureDetails.push(
					await this.buildFailure({
						record,
						repository,
						message: record.message,
						stage: record.kind === 'refresh' ? 'discovery' : 'unknown',
						error,
					}),
				);
			}
			record.logs.push(record.message);
		}
	}

	private async probeGitReadiness(state: RepositoryState, signal: AbortSignal): Promise<GitReadiness | null> {
		const workingCopy = state.workingCopy;
		if (workingCopy === null || !workingCopy.ready) {
			return null;
		}
		return this.dependencies.readiness(workingCopy.path, signal, {
			gitConfig: authorization(state.repository, this.token),
		});
	}

	private inferFailureStage(message: string): DashboardFailureStage {
		if (/verification|verify/iu.test(message)) {
			return 'verification';
		}
		if (/commit/iu.test(message)) {
			return 'commit';
		}
		if (/push/iu.test(message)) {
			return 'push';
		}
		if (/install|lockfile|manifest|dependency input/iu.test(message)) {
			return 'installation';
		}
		if (/discover/iu.test(message)) {
			return 'discovery';
		}
		if (/scan/iu.test(message)) {
			return 'scan';
		}
		return 'update';
	}

	private failureSelections(repository: string, selections: readonly DashboardSelection[]): DashboardFailureSelection[] {
		const state = this.repositories.get(repository);
		const findings = state?.report?.findings ?? [];
		return selections.flatMap((selection) => {
			const finding = findings.find((item) => item.id === selection.id);
			if (!finding) {
				return [
					{
						id: selection.id,
						project: '.',
						section: 'dependencies' as const,
						package: selection.id,
						declared: 'unknown',
						current: null,
						target: selection.target,
						replacement: null,
					},
				];
			}
			return [
				{
					id: finding.id,
					project: finding.project,
					section: finding.section,
					package: finding.package,
					declared: finding.declared,
					current: finding.current ?? null,
					target: finding.target ?? selection.target,
					replacement: finding.replacement ?? null,
				},
			];
		});
	}

	private failureEnvironment(repository: string): DashboardFailureEnvironment {
		const state = this.repositories.get(repository);
		const managers = [
			...new Set(
				(state?.report?.projects ?? [])
					.map((project) => project.manager)
					.filter((manager): manager is string => typeof manager === 'string' && manager.length > 0),
			),
		];
		return {
			platform: process.platform,
			nodeVersion: process.version,
			packageManager: managers.length > 0 ? managers.join(', ') : null,
		};
	}

	private async buildFailure(options: {
		readonly record: JobRecord;
		readonly repository: string;
		readonly message: string;
		readonly stage: DashboardFailureStage;
		readonly error?: unknown;
		readonly selections?: readonly DashboardSelection[];
	}): Promise<DashboardJobFailure> {
		const {record, repository} = options;
		const error = options.error;
		const structured = error instanceof UpdateFailureError ? error : null;
		const stage = structured?.stage ?? (options.stage === 'unknown' ? this.inferFailureStage(options.message) : options.stage);
		const commandMatch = /^(.+?)\s+(?:exited with|timed out)\b[^\n]*(?:\n|$)/u.exec(options.message);
		const exitMatch = /exited with (\d+)/u.exec(options.message);
		const failedCommand = structured?.failedCommand ?? (commandMatch?.[1]?.trim() || null);
		const exitCode = structured?.exitCode ?? (exitMatch?.[1] === undefined ? null : Number(exitMatch[1]));
		const messageLines = options.message.split('\n');
		const output = structured?.output ?? (messageLines.length > 1 ? messageLines.slice(1).join('\n').trim() : '');
		const outputTruncated =
			Boolean(structured?.outputTruncated) ||
			options.message.includes('exceeded the output limit') ||
			options.message.includes('timed out after') ||
			output.includes('…');
		const repoState = this.repositories.get(repository);
		let workingCopy: DashboardFailureWorkingCopy | null = null;
		if (repoState) {
			const current = repoState.workingCopy;
			let git = repoState.git;
			if (current !== null && current.ready) {
				try {
					git = await this.probeGitReadiness(repoState, this.lifetime.signal);
					repoState.git = git;
				} catch {
					// Keep the last known readiness state when inspection fails.
				}
			}
			let files: string[] = [];
			let diff = '';
			let diffTruncated = false;
			if (current !== null && current.ready && repoState.report !== null) {
				try {
					const changes = await this.dependencies.changes(current.path, repoState.report, this.lifetime.signal);
					files = [...changes.files];
					diff = changes.diff;
					if (diff.length > FAILURE_DIFF_LIMIT) {
						diff = `${diff.slice(0, FAILURE_DIFF_LIMIT)}\n… [diff truncated]`;
						diffTruncated = true;
					}
				} catch {
					// Working-copy change inspection is best-effort diagnostic context.
				}
			}
			workingCopy = {
				path: current?.path ?? null,
				ready: current?.ready ?? false,
				kind: current?.kind ?? null,
				git,
				files,
				diff,
				diffTruncated,
			};
		}
		const logs = record.logs.filter((line) => line.startsWith(`${repository}:`) || line.startsWith(`! ${repository}:`));
		const logsTruncated = record.logsTruncated || logs.some((line) => line.endsWith('…'));
		return {
			repository,
			message: options.message,
			stage,
			failedCommand,
			exitCode,
			output,
			outputTruncated,
			logs,
			logsTruncated,
			selections: this.failureSelections(repository, options.selections ?? []),
			workingCopy,
			environment: this.failureEnvironment(repository),
		};
	}

	private async scanOne(name: string, signal: AbortSignal): Promise<FleetRepository> {
		const state = this.requireRepository(name);
		state.workingCopy = await this.resolveRepositoryWorkingCopy(state.repository, signal);
		const report = await this.dependencies.scanRepository(state.repository, {
			root: this.root,
			config: this.effectiveConfig(),
			token: this.token,
			apiUrl: this.apiUrl,
			signal,
			useLocalPaths: true,
			requireVerification: state.workingCopy.kind !== null,
			discovery: this.workingCopyIndex(),
			...(this.defaultMinimumReleaseAge === undefined ? {} : {defaultMinimumReleaseAge: this.defaultMinimumReleaseAge}),
		});
		state.report = report;
		state.scannedAt = new Date().toISOString();
		if (report.status !== 'error') {
			state.releasesCheckedAt = state.scannedAt;
		}
		state.workingCopy = await this.resolveRepositoryWorkingCopy(state.repository, signal);
		state.git = await this.probeGitReadiness(state, signal);
		try {
			state.refreshFingerprint = (await this.refreshProbe(name, false, signal)).fingerprint;
		} catch {
			signal.throwIfAborted();
			state.refreshFingerprint = null;
		}
		return report;
	}

	private async refreshProbe(name: string, checkRemote: boolean, signal: AbortSignal): Promise<RepositoryRefreshProbe> {
		const state = this.requireRepository(name);
		const workingCopy = await this.resolveRepositoryWorkingCopy(state.repository, signal);
		state.workingCopy = workingCopy;
		return this.dependencies.refreshState({
			root: this.root,
			checkout: this.persistedConfig.checkout,
			repository: state.repository,
			workingCopy,
			config: await this.configForWorkingCopy(name, workingCopy),
			token: this.token,
			signal,
			checkRemote,
			scannedCommit: state.report?.commit ?? null,
			...(this.defaultMinimumReleaseAge === undefined ? {} : {defaultMinimumReleaseAge: this.defaultMinimumReleaseAge}),
		});
	}

	private async refreshNeeded(name: string, signal: AbortSignal): Promise<boolean> {
		const state = this.requireRepository(name);
		if (state.report === null || state.report.status === 'error' || state.refreshFingerprint === null) {
			return true;
		}
		try {
			const probe = await this.refreshProbe(name, true, signal);
			return probe.remoteChanged || probe.fingerprint === null || probe.fingerprint !== state.refreshFingerprint;
		} catch {
			signal.throwIfAborted();
			return true;
		}
	}

	private replaceRepositories(listed: readonly Repository[]): {readonly added: number; readonly removed: number} {
		const listedNames = new Set(listed.map((repository) => repository.name));
		let removed = 0;
		for (const name of [...this.repositories.keys()]) {
			if (!listedNames.has(name)) {
				this.repositories.delete(name);
				removed++;
			}
		}
		let added = 0;
		for (const repository of listed) {
			if (!this.repositories.has(repository.name)) {
				added++;
			}
			this.repositories.set(repository.name, {
				repository,
				report: null,
				scannedAt: null,
				releasesCheckedAt: null,
				workingCopy: null,
				git: null,
				refreshFingerprint: null,
			});
		}
		return {added, removed};
	}

	private async reloadRepositories(record: JobRecord, signal: AbortSignal): Promise<string[]> {
		record.message = 'Reloading repositories from GitHub...';
		this.emit();
		const listed = await this.dependencies.listRepositories({
			owner: this.ownerOption,
			apiUrl: this.apiUrl,
			token: this.token,
			signal,
		});
		signal.throwIfAborted();
		const {added, removed} = this.replaceRepositories(listed.repositories);
		this.ownerName = listed.owner;
		record.logs.push(`Repository list reloaded: ${added} added, ${removed} removed.`);
		this.workingCopyDiscovery = await discoverWorkingCopies(this.root, this.persistedConfig, signal);
		await this.prepareRepositories();
		const active: string[] = [];
		for (const [name, state] of this.repositories) {
			const skip = fleetRepositorySkip(state.repository, this.persistedConfig.repositories);
			if (skip === null) {
				active.push(name);
			} else {
				const configuration = repositoryConfiguration(this.persistedConfig, name, null, {
					skip: {reason: skip.reason, origin: skip.origin},
				});
				state.report = skippedFleetRepository(state.repository, skip.reason, state.workingCopy, configuration);
				state.scannedAt = new Date().toISOString();
			}
		}
		record.repositoryNames = active;
		record.total = active.length;
		this.emit();
		return active;
	}

	private async executeRefresh(record: JobRecord, spec: RefreshSpec, signal: AbortSignal): Promise<void> {
		let names: readonly string[];
		if (spec.reload === true) {
			this.reloadingInventory = true;
			try {
				names = await this.reloadRepositories(record, signal);
			} finally {
				this.reloadingInventory = false;
				this.pump();
			}
		} else {
			this.workingCopyDiscovery = await discoverWorkingCopies(this.root, this.persistedConfig, signal);
			names = spec.repositoryNames;
		}
		let next = 0;
		let completed = 0;
		let refreshed = 0;
		let unchanged = 0;
		let failures = 0;
		const worker = async (): Promise<void> => {
			for (;;) {
				signal.throwIfAborted();
				const index = next++;
				const name = names[index];
				if (name === undefined) {
					return;
				}
				record.activeRepositories.add(name);
				record.current = [...record.activeRepositories].join(', ');
				record.message = spec.mode === 'changed' ? `Checking ${name}...` : `Refreshing ${name}...`;
				this.emit();
				try {
					if (spec.mode === 'changed' && !(await this.refreshNeeded(name, signal))) {
						completed++;
						unchanged++;
						record.logs.push(`${name}: inputs unchanged (release check skipped)`);
						continue;
					}
					record.message = `Rescanning ${name} and checking for new releases...`;
					this.emit();
					const report = await this.scanOne(name, signal);
					completed++;
					refreshed++;
					record.logs.push(
						report.status === 'error'
							? `${name}: ${report.reason ?? 'Scan incomplete.'}`
							: `${name}: rescanned and checked releases (${report.totals.eligible} eligible update(s))`,
					);
				} catch (error) {
					signal.throwIfAborted();
					completed++;
					failures++;
					const message = errorMessage(error);
					record.logs.push(`${name}: ${message}`);
					record.failureDetails.push(
						await this.buildFailure({
							record,
							repository: name,
							message,
							stage: /discover|local path|config/iu.test(message) ? 'discovery' : 'scan',
							error,
						}),
					);
				} finally {
					record.activeRepositories.delete(name);
					record.finishedRepositories.add(name);
					record.completed = completed;
					record.current = [...record.activeRepositories].join(', ') || null;
					this.emit();
					this.pump();
				}
			}
		};
		await Promise.all(Array.from({length: Math.min(this.persistedConfig.concurrency, names.length)}, worker));
		signal.throwIfAborted();
		record.current = null;
		record.refresh = {mode: spec.mode, checked: names.length, refreshed, unchanged, failed: failures};
		if (spec.mode === 'changed') {
			if (failures > 0) {
				record.status = 'failed';
			}
			record.message = `${names.length} repositories checked for input changes · ${refreshed} rescanned and checked for releases · ${unchanged} unchanged (release check skipped) · ${failures} failed.`;
		} else if (failures > 0) {
			record.status = 'failed';
			record.message = `${failures} repository release check failed.`;
		} else {
			record.message = `Rescanned ${completed} repository(ies) and checked for new releases.`;
		}
	}

	private validateSelections(selections: readonly DashboardSelection[]): DashboardSelection[] {
		if (selections.length === 0) {
			throw new DashboardError('Select at least one eligible dependency update.');
		}
		const seen = new Set<string>();
		const normalized: DashboardSelection[] = [];
		for (const selection of selections) {
			const state = this.repositories.get(selection.repository);
			if (!state) {
				throw new DashboardError(`Unknown repository: ${selection.repository}.`);
			}
			const key = `${selection.repository}\u0000${selection.id}`;
			if (seen.has(key)) {
				throw new DashboardError(`Duplicate selection: ${selection.id} in ${selection.repository}.`);
			}
			seen.add(key);
			if (state.report === null) {
				throw new DashboardError(`${selection.repository} has not been scanned yet.`, 409);
			}
			if (state.report.status === 'skipped') {
				throw new DashboardError(`${selection.repository} is skipped by configuration.`, 409);
			}
			const workingCopy = state.workingCopy;
			if (workingCopy === null) {
				throw new DashboardError(`${selection.repository} has no local working copy and is read-only.`, 409);
			}
			if (workingCopy.kind === 'duplicate') {
				throw new DashboardError(
					`Duplicate local working copies found for ${selection.repository}: ${(workingCopy.candidates ?? [workingCopy.path]).join(', ')}. Keep one checkout or configure localPaths.`,
					409,
				);
			}
			if (!workingCopy.ready && workingCopy.kind !== 'managed') {
				throw new DashboardError(`Local working copy is unavailable: ${workingCopy.path}.`, 409);
			}
			if (state.git !== null && !state.git.ready) {
				throw new DashboardError(`${selection.repository} cannot be updated: ${state.git.reason} ${state.git.suggestion}`, 409);
			}
			if (blockingProblems(state.report.problems).length > 0) {
				throw new DashboardError(`${selection.repository} has scan problems. Resolve them and refresh before updating.`, 409);
			}
			const finding = state.report.findings.find((item) => item.id === selection.id);
			if (!finding) {
				throw new DashboardError(`Selection is stale: ${selection.id} is no longer available in ${selection.repository}.`, 409);
			}
			if (finding.status !== 'update' || finding.target === undefined) {
				throw new DashboardError(`Selection is stale: ${selection.id} is no longer an eligible update.`, 409);
			}
			if (finding.target !== selection.target) {
				throw new DashboardError(`Selection is stale: ${selection.id} target changed from ${selection.target} to ${finding.target}.`, 409);
			}
			normalized.push({repository: selection.repository, id: selection.id, target: finding.target});
		}
		return normalized;
	}

	private updateLabel(selections: readonly DashboardSelection[]): string {
		const repositories = [...new Set(selections.map((selection) => selection.repository))];
		if (selections.length === 1) {
			const only = selections[0];
			if (only === undefined) {
				return 'Update dependency';
			}
			const finding = this.repositories.get(only.repository)?.report?.findings.find((item) => item.id === only.id);
			return `Update ${finding?.package ?? only.id} in ${only.repository}`;
		}
		if (repositories.length === 1) {
			return `Update ${selections.length} dependencies in ${repositories[0] ?? 'repository'}`;
		}
		return `Update ${selections.length} dependencies across ${repositories.length} repositories`;
	}

	/**
	 * Queues a refresh for all active repositories or one named repository.
	 *
	 * `changed` skips repositories whose scan inputs and remote commit match their
	 * last successful scan. A named repository always performs a full scan.
	 */
	refresh(repository?: string, mode: DashboardRefreshMode = 'all'): DashboardJob {
		if (repository !== undefined) {
			const state = this.requireRepository(repository);
			if (fleetRepositorySkipReason(state.repository, this.persistedConfig.repositories) !== null) {
				throw new DashboardError(`${repository} is skipped by the fleet configuration.`, 409);
			}
			return this.enqueue({kind: 'refresh', mode: 'all', repositoryNames: [repository], label: `Check ${repository} for new releases`});
		}
		const names = [...this.repositories.values()]
			.filter((state) => fleetRepositorySkipReason(state.repository, this.persistedConfig.repositories) === null)
			.map((state) => state.repository.name);
		const reload = mode === 'all';
		if (names.length === 0 && !(reload && this.repositories.size === 0)) {
			throw new DashboardError('No repositories are selected for scanning.', 409);
		}
		return this.enqueue({
			kind: 'refresh',
			mode,
			repositoryNames: names,
			label: mode === 'changed' ? 'Rescan changed inputs' : 'Check all repositories for new releases',
			...(reload ? {reload: true} : {}),
		});
	}

	/** Validates a dependency selection and queues a verified update operation. */
	update(selections: readonly DashboardSelection[]): DashboardJob {
		const normalized = this.validateSelections(selections);
		const repositoryNames = [...new Set(normalized.map((selection) => selection.repository))].sort((left, right) =>
			left.localeCompare(right, 'en'),
		);
		return this.enqueue({
			kind: 'update',
			selections: normalized,
			repositoryNames,
			label: this.updateLabel(normalized),
		});
	}

	private async executeUpdate(record: JobRecord, spec: UpdateSpec, signal: AbortSignal): Promise<void> {
		this.workingCopyDiscovery = await discoverWorkingCopies(this.root, this.persistedConfig, signal);
		const result: {updated: number; changedFiles: {repository: string; path: string}[]; failures: DashboardJobFailure[]} = {
			updated: 0,
			changedFiles: [],
			failures: [],
		};
		record.result = result;
		const groups = new Map<string, DashboardSelection[]>();
		for (const selection of spec.selections) {
			const group = groups.get(selection.repository) ?? [];
			group.push(selection);
			groups.set(selection.repository, group);
		}
		let completed = 0;
		for (const [name, selections] of groups) {
			signal.throwIfAborted();
			record.activeRepositories.add(name);
			record.current = name;
			record.message = `Updating ${name}...`;
			this.emit();
			const state = this.requireRepository(name);
			try {
				const workingCopy = await this.dependencies.ensureWorkingCopy({
					root: this.root,
					config: this.persistedConfig,
					repository: state.repository,
					token: this.token,
					signal,
					discovery: this.workingCopyIndex(),
				});
				state.workingCopy = workingCopy;
				const onOutput = (rawLine: string): void => {
					const line = stripVTControlCharacters(rawLine).trimEnd();
					if (line.length === 0) {
						return;
					}
					const bounded = line.length > MAX_LOG_LINE_LENGTH ? `${line.slice(0, MAX_LOG_LINE_LENGTH)}…` : line;
					if (bounded !== line) {
						record.logsTruncated = true;
					}
					record.logs.push(`${name}: ${bounded}`);
					if (record.logs.length > JOB_LOG_LIMIT) {
						record.logs.splice(0, record.logs.length - JOB_LOG_LIMIT);
						record.logsTruncated = true;
					}
					this.emit();
				};
				const updated: RepositoryUpdateResult = await this.dependencies.updateRepository({
					root: workingCopy.path,
					config: await this.configForWorkingCopy(name, workingCopy),
					selections: selections.map(({id, target}) => ({id, target})),
					signal,
					onOutput,
					gitConfig: authorization(state.repository, this.token),
					...(this.defaultMinimumReleaseAge === undefined ? {} : {defaultMinimumReleaseAge: this.defaultMinimumReleaseAge}),
				});
				result.updated += updated.updates.length;
				for (const path of updated.changed) {
					result.changedFiles.push({repository: name, path});
				}
				record.logs.push(
					`${name}: updated ${updated.updates.map((item) => `${item.package} ${item.current ?? '?'} -> ${item.target}`).join(', ')}`,
				);
				if (updated.changed.length > 0) {
					record.logs.push(`${name}: changed ${updated.changed.join(', ')}`);
				}
				try {
					const report = await this.scanOne(name, signal);
					if (report.status === 'error') {
						record.logs.push(`! ${name}: updated, but refresh reported ${report.reason ?? 'a scan problem'}`);
					}
				} catch (error) {
					signal.throwIfAborted();
					record.logs.push(`! ${name}: updated, but automatic refresh failed: ${errorMessage(error)}`);
				}
			} catch (error) {
				if (signal.aborted) {
					record.activeRepositories.delete(name);
					throw error;
				}
				const message = errorMessage(error);
				record.logs.push(`! ${name}: ${message}`);
				const failure = await this.buildFailure({
					record,
					repository: name,
					message,
					stage: 'unknown',
					error,
					selections,
				});
				result.failures.push(failure);
				record.failureDetails.push(failure);
			}
			record.activeRepositories.delete(name);
			record.finishedRepositories.add(name);
			completed++;
			record.completed = completed;
			record.current = null;
			record.result = {
				updated: result.updated,
				changedFiles: result.changedFiles.map((file) => ({...file})),
				failures: result.failures.map((failure) => this.cloneFailure(failure)),
			};
			this.emit();
		}
		signal.throwIfAborted();
		record.current = null;
		if (result.failures.length > 0) {
			record.status = 'failed';
			record.message = `Updated ${result.updated} dependencies; ${result.failures.length} repository(ies) failed.`;
		} else {
			record.message = `Updated ${result.updated} dependencies in ${groups.size} repository(ies).`;
		}
	}

	/** Cancels a queued or running operation. */
	cancelJob(id: string): DashboardJob {
		const record = this.jobs.find((job) => job.id === id);
		if (!record) {
			throw new DashboardError(`Unknown operation: ${id}.`, 404);
		}
		if (record.status === 'queued') {
			record.status = 'cancelled';
			record.finishedAt = new Date().toISOString();
			record.message = 'Cancelled before start.';
			this.emit();
			this.pump();
			this.resolveIdleIfReady();
		} else if (record.status === 'running') {
			record.controller?.abort();
			record.message = 'Cancelling...';
			this.emit();
		} else {
			throw new DashboardError(`Operation ${id} is already ${record.status}.`, 409);
		}
		return this.snapshotJob(record);
	}

	/** Requeues a failed or cancelled operation after revalidating its selection. */
	retryJob(id: string): DashboardJob {
		const record = this.jobs.find((job) => job.id === id);
		if (!record) {
			throw new DashboardError(`Unknown operation: ${id}.`, 404);
		}
		if (record.status !== 'failed' && record.status !== 'cancelled') {
			throw new DashboardError(`Operation ${id} is ${record.status} and cannot be retried.`, 409);
		}
		if (record.spec.kind === 'update') {
			const selections = this.validateSelections(record.spec.selections);
			return this.enqueue({
				kind: 'update',
				selections,
				repositoryNames: record.spec.repositoryNames,
				label: `Retry: ${record.spec.label}`,
			});
		}
		if (record.spec.reload === true) {
			return this.enqueue({
				kind: 'refresh',
				mode: record.spec.mode,
				repositoryNames: [],
				label: `Retry: ${record.spec.label}`,
				reload: true,
			});
		}
		for (const name of record.spec.repositoryNames) {
			this.requireRepository(name);
		}
		return this.enqueue({
			kind: 'refresh',
			mode: record.spec.mode,
			repositoryNames: record.spec.repositoryNames,
			label: `Retry: ${record.spec.label}`,
		});
	}

	private serializeConfig<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.configOperations.then(operation, operation);
		this.configOperations = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}

	/** Previews the discovery impact of adding repository-specific exclusions without saving them. */
	async previewExclusions(repository: string, paths: readonly string[]): Promise<DashboardExclusionPreview> {
		const state = this.requireRepository(repository);
		if (this.isRepositorySkipped(state)) {
			throw new DashboardError(`${repository} is skipped by configuration.`, 409);
		}
		if (paths.length === 0) {
			throw new DashboardError('Enter at least one exclusion path.');
		}
		let normalized: string[];
		let nextFleet: FleetConfig;
		try {
			normalized = paths.map(normalizeExcludePattern);
			nextFleet = withFleetExcludeRules(this.effectiveConfig(), repository, normalized);
		} catch (error) {
			throw new DashboardError(errorMessage(error), 400);
		}
		const workingCopy = await this.resolveRepositoryWorkingCopy(state.repository, this.lifetime.signal);
		if (!workingCopy.ready) {
			throw new DashboardError(`Local working copy is unavailable for exclusion preview: ${workingCopy.path}.`, 409);
		}
		try {
			const local = await readRepositoryConfig(workingCopy.path);
			const [current, next] = await Promise.all([
				discover(workingCopy.path, scanConfigFor(this.effectiveConfig(), repository, local)),
				discover(workingCopy.path, scanConfigFor(nextFleet, repository, local)),
			]);
			const currentProblems = blockingProblems(current.problems);
			const projectedProblems = blockingProblems(next.problems);
			const projectedPaths = new Set(next.projects.map((project) => project.path));
			return {
				repository,
				paths: normalized,
				current: {projects: current.projects.length, problems: currentProblems.length},
				projected: {projects: next.projects.length, problems: projectedProblems.length},
				removedProjects: current.projects.map((project) => project.path).filter((path) => !projectedPaths.has(path)),
				remainingProblems: projectedProblems,
			};
		} catch (error) {
			throw new DashboardError(`Could not preview exclusions: ${errorMessage(error)}`, 400);
		}
	}

	/** Adds persisted repository-specific directory exclusions and refreshes the repository. */
	async exclude(repository: string, paths: string | readonly string[]): Promise<DashboardJob> {
		const state = this.requireRepository(repository);
		if (this.isRepositorySkipped(state)) {
			throw new DashboardError(`${repository} is skipped by configuration.`, 409);
		}
		const values = typeof paths === 'string' ? [paths] : [...paths];
		if (values.length === 0) {
			throw new DashboardError('Enter at least one exclusion path.');
		}
		return this.serializeConfig(async () => {
			try {
				this.persistedConfig = await addFleetExcludeRules(this.configPath, this.persistedConfig, repository, values);
			} catch (error) {
				throw new DashboardError(errorMessage(error), 400);
			}
			const job = this.refresh(repository);
			this.emit();
			return job;
		});
	}

	/** Replaces a persisted repository-specific directory exclusion and refreshes the repository. */
	async replaceExclude(repository: string, previousPath: string, path: string): Promise<DashboardJob> {
		const state = this.requireRepository(repository);
		if (this.isRepositorySkipped(state)) {
			throw new DashboardError(`${repository} is skipped by configuration.`, 409);
		}
		return this.serializeConfig(async () => {
			try {
				this.persistedConfig = await replaceFleetExcludeRule(this.configPath, this.persistedConfig, repository, previousPath, path);
			} catch (error) {
				throw new DashboardError(errorMessage(error), 400);
			}
			const job = this.refresh(repository);
			this.emit();
			return job;
		});
	}

	/** Removes a persisted repository-specific exclusion and refreshes the repository to restore discovery. */
	async removeExclude(repository: string, path: string): Promise<DashboardJob> {
		const state = this.requireRepository(repository);
		if (this.isRepositorySkipped(state)) {
			throw new DashboardError(`${repository} is skipped by configuration.`, 409);
		}
		return this.serializeConfig(async () => {
			try {
				this.persistedConfig = await removeFleetExcludeRule(this.configPath, this.persistedConfig, repository, path);
			} catch (error) {
				throw new DashboardError(errorMessage(error), 400);
			}
			const job = this.refresh(repository);
			this.emit();
			return job;
		});
	}

	/** Reads uncommitted manifest and lockfile changes for a mapped local checkout. */
	async changes(repository: string): Promise<RepositoryChanges> {
		const state = this.requireRepository(repository);
		const workingCopy = state.workingCopy;
		if (workingCopy === null) {
			throw new DashboardError(`${repository} has no local working copy and is read-only.`, 409);
		}
		if (!workingCopy.ready) {
			throw new DashboardError(
				workingCopy.kind === 'duplicate'
					? `Duplicate local working copies found: ${(workingCopy.candidates ?? [workingCopy.path]).join(', ')}.`
					: workingCopy.kind === 'managed'
						? `Managed working copy has not been created yet: ${workingCopy.path}. Start an update or refresh first.`
						: `Configured local checkout is unavailable: ${workingCopy.path}.`,
				409,
			);
		}
		if (state.report === null) {
			throw new DashboardError(`${repository} has not been scanned yet.`, 409);
		}
		try {
			return await this.dependencies.changes(workingCopy.path, state.report, this.lifetime.signal);
		} catch (error) {
			throw new DashboardError(errorMessage(error), 400);
		}
	}

	/** Waits until all queued and running operations have settled. */
	whenIdle(): Promise<void> {
		if (this.running.size === 0 && !this.jobs.some((job) => job.status === 'queued')) {
			return Promise.resolve();
		}
		return new Promise((resolve) => {
			this.idleWaiters.push(resolve);
		});
	}

	/** Aborts active operations and stops the scheduler. */
	stop(): Promise<void> {
		if (this.stopPromise !== undefined) {
			return this.stopPromise;
		}
		this.stopping = true;
		this.lifetime.abort();
		const now = new Date().toISOString();
		for (const record of this.jobs) {
			if (record.status === 'queued') {
				record.status = 'cancelled';
				record.finishedAt = now;
				record.message = 'Cancelled because the server stopped.';
			} else if (record.status === 'running') {
				record.controller?.abort();
			}
		}
		this.emit();
		const running = [...this.running.values()].map(({promise}) => promise);
		this.stopPromise = Promise.allSettled(running).then(() => {
			this.emit();
			this.resolveIdleIfReady();
		});
		return this.stopPromise;
	}
}

/** Creates the live dashboard service and starts its initial repository scan. */
export function createDashboardService(options: DashboardServiceOptions): Promise<DashboardService> {
	return DashboardService.create(options);
}
