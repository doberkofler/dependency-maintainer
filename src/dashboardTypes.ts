/**
 * Browser-safe dashboard data contracts shared by the server, static report
 * adapters, and the bundled browser runtime.
 *
 * Keep this module free of Node.js imports so the browser TypeScript project
 * can type-check against the same state shapes.
 */

export type DashboardSection = 'dependencies' | 'devDependencies' | 'optionalDependencies' | 'peerDependencies';

export type DashboardWorkingCopyKind = 'configured' | 'discovered' | 'managed' | 'duplicate';

export type DashboardFleetStatus = 'updates' | 'review' | 'clean' | 'unsupported' | 'skipped' | 'error';

export type DashboardFindingStatus = 'update' | 'manual' | 'blocked' | 'deferred' | 'linked' | 'unsupported' | 'acknowledged';

export type DashboardPeerBlocker = {
	readonly package: string;
	readonly version: string;
	readonly range: string;
	readonly source: 'installed' | 'candidate';
	readonly resolution?: string;
};

export type DashboardFinding = {
	readonly id: string;
	readonly project: string;
	readonly section: DashboardSection;
	readonly package: string;
	readonly declared: string;
	readonly status: DashboardFindingStatus;
	readonly reason: string;
	readonly current?: string;
	readonly latest?: string;
	readonly target?: string;
	readonly replacement?: string;
	readonly peerBlockers?: readonly DashboardPeerBlocker[];
};

export type DashboardProblemSeverity = 'error' | 'warning' | 'info';

export type DashboardProblem = {
	readonly project: string;
	readonly message: string;
	readonly code: string;
	readonly severity: DashboardProblemSeverity;
	readonly suggestion: string;
};

export type DashboardProject = {
	readonly path: string;
	readonly manager: string | null;
	readonly workspace: string | null;
	readonly lockfile: string | null;
	readonly verify: readonly string[] | null;
	readonly verifySource?: 'configured' | 'verify' | 'ci' | undefined;
	readonly verifyWarning?: string | null | undefined;
	readonly status: 'supported' | 'unsupported';
};

export type DashboardRelease = {
	readonly tag: string;
	readonly url: string;
	readonly publishedAt: string | null;
	readonly commitsSince: number | null;
	readonly compareUrl: string | null;
};

export type DashboardTotals = {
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

export type DashboardConfigOrigin = 'global' | 'repository' | 'fleet-override';

export type DashboardDeferRuleValue = {
	readonly package: string;
	readonly project?: string | undefined;
	readonly to: string;
	readonly reason: string;
};

export type DashboardAcknowledgeRuleValue = {
	readonly package: string;
	readonly declared: string;
	readonly project?: string | undefined;
	readonly reason: string;
};

export type DashboardDiscovery = {
	readonly mode: 'auto' | 'workspace' | 'recursive';
	readonly respectGitignore: boolean;
	readonly includeNestedRepositories: boolean;
};

export type RepositoryConfiguration = {
	readonly localConfig: string | null;
	readonly description: string | null;
	readonly skip: {readonly reason: string; readonly origin: 'global' | 'repository' | 'system'} | null;
	readonly discovery: {readonly value: DashboardDiscovery; readonly origin: DashboardConfigOrigin};
	readonly verify: {readonly command: readonly string[] | null; readonly origin: DashboardConfigOrigin | 'default'};
	readonly verifyByProject: readonly {
		readonly project: string;
		readonly command: readonly string[];
		readonly origin: DashboardConfigOrigin;
	}[];
	readonly verifyIgnored: boolean;
	readonly excludes: readonly {readonly pattern: string; readonly origin: DashboardConfigOrigin}[];
	readonly defers: readonly {readonly rule: DashboardDeferRuleValue; readonly origin: DashboardConfigOrigin}[];
	readonly acknowledgements: readonly {readonly rule: DashboardAcknowledgeRuleValue; readonly origin: DashboardConfigOrigin}[];
};

export type DashboardReport = {
	readonly name: string;
	readonly url: string;
	readonly localPath: string | null;
	readonly localKind?: DashboardWorkingCopyKind;
	readonly localReady?: boolean;
	readonly localCandidates?: readonly string[];
	readonly cloneUrl?: string;
	readonly private: boolean;
	readonly archived: boolean;
	readonly fork: boolean;
	readonly defaultBranch: string;
	readonly pushedAt: string | null;
	readonly commit: string | null;
	readonly latestRelease: DashboardRelease | null;
	readonly checks: 'success' | 'failure' | 'pending' | 'none';
	readonly deployment: {readonly environment: string; readonly state: string; readonly createdAt: string} | null;
	readonly status: DashboardFleetStatus;
	readonly reason: string | null;
	readonly totals: DashboardTotals;
	readonly projects: readonly DashboardProject[];
	readonly findings: readonly DashboardFinding[];
	readonly problems: readonly DashboardProblem[];
	readonly warnings: readonly string[];
	readonly configuration?: RepositoryConfiguration;
};

export type DashboardGitReadiness = {
	readonly ready: boolean;
	readonly state: string;
	readonly branch: string | null;
	readonly upstream: string | null;
	readonly ahead: number;
	readonly behind: number;
	readonly staged: number;
	readonly modified: number;
	readonly untracked: number;
	readonly summary: string;
	readonly reason: string;
	readonly suggestion: string;
};

export type DashboardDeferRule = {
	readonly index?: number;
	readonly package: string;
	readonly project: string | null;
	readonly to: string;
	readonly reason: string;
};

export type DashboardRepository = {
	readonly name: string;
	readonly url: string;
	readonly localPath: string | null;
	readonly localKind: DashboardWorkingCopyKind | null;
	readonly localReady: boolean;
	readonly localCandidates?: readonly string[];
	readonly private: boolean;
	readonly archived: boolean;
	readonly fork: boolean;
	readonly writable: boolean;
	readonly git: DashboardGitReadiness | null;
	readonly busy: boolean;
	readonly scannedAt: string | null;
	readonly releasesCheckedAt: string | null;
	readonly report: DashboardReport | null;
	readonly deferRules: readonly DashboardDeferRule[];
	readonly excludeRules: readonly string[];
	readonly globalExcludeRules: readonly string[];
	readonly configuration: RepositoryConfiguration | null;
};

export type DashboardRefreshMode = 'all' | 'changed';

export type DashboardJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export type DashboardJobKind = 'refresh' | 'update';

export type DashboardFailureStage =
	| 'discovery'
	| 'scan'
	| 'git'
	| 'installation'
	| 'verification'
	| 'commit'
	| 'push'
	| 'refresh'
	| 'update'
	| 'unknown';

export type DashboardFailureSelection = {
	readonly id: string;
	readonly project: string;
	readonly section: DashboardSection;
	readonly package: string;
	readonly declared: string;
	readonly current: string | null;
	readonly target: string | null;
	readonly replacement: string | null;
};

export type DashboardFailureWorkingCopy = {
	readonly path: string | null;
	readonly ready: boolean;
	readonly kind: DashboardWorkingCopyKind | null;
	readonly git: DashboardGitReadiness | null;
	readonly files: readonly string[];
	readonly diff: string;
	readonly diffTruncated: boolean;
};

export type DashboardFailureEnvironment = {
	readonly platform: string;
	readonly nodeVersion: string;
	readonly packageManager: string | null;
};

export type DashboardJobFailure = {
	readonly repository: string;
	readonly message: string;
	readonly stage: DashboardFailureStage;
	readonly failedCommand: string | null;
	readonly exitCode: number | null;
	readonly output: string;
	readonly outputTruncated: boolean;
	readonly logs: readonly string[];
	readonly logsTruncated: boolean;
	readonly selections: readonly DashboardFailureSelection[];
	readonly workingCopy: DashboardFailureWorkingCopy | null;
	readonly environment: DashboardFailureEnvironment;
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

export type DashboardCapabilities = {
	readonly observeJobs: boolean;
	readonly refreshRepositories: boolean;
	readonly applyUpdates: boolean;
	readonly inspectChanges: boolean;
	readonly manageExclusions: boolean;
	readonly copyPromptAndCommands: boolean;
	readonly copyAnyValue: boolean;
	readonly diagnoseFailedOperation: boolean;
	readonly selectFindings: boolean;
	readonly filterRepositories: boolean;
};

export type EmbeddedDashboardState = {
	readonly capabilities: DashboardCapabilities;
	readonly state: DashboardState;
};
