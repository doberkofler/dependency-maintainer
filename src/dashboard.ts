import {basename} from 'node:path';

import {staticFleetDashboardCapabilities, staticLocalDashboardCapabilities, type DashboardCapabilities} from './dashboardModel.js';
import {renderDashboardShell} from './dashboardShell.js';
import {repositoryStatus, type FleetProject, type FleetReport, type FleetRepository} from './fleet.js';
import {blockingProblems} from './project.js';
import {type Report} from './scan.js';

export {dashboardCliBlockReason, dashboardCommands, dashboardPrompt, type DashboardSelection} from './dashboardModel.js';

type StaticDashboardRepository = {
	readonly name: string;
	readonly url: string;
	readonly localPath: string | null;
	readonly localKind: string | null;
	readonly localReady: boolean;
	readonly localCandidates?: readonly string[];
	readonly private: boolean;
	readonly archived: boolean;
	readonly fork: boolean;
	readonly writable: false;
	readonly git: null;
	readonly busy: false;
	readonly scannedAt: null;
	readonly report: FleetRepository;
	readonly deferRules: readonly never[];
	readonly excludeRules: readonly string[];
	readonly globalExcludeRules: readonly string[];
	readonly configuration: FleetRepository['configuration'] | null;
};

type StaticDashboardState = {
	readonly version: 1;
	readonly root: string;
	readonly owner: string;
	readonly generatedAt: string;
	readonly repositories: readonly StaticDashboardRepository[];
	readonly jobs: readonly never[];
};

function staticRepository(repository: FleetRepository): StaticDashboardRepository {
	return {
		name: repository.name,
		url: repository.url,
		localPath: repository.localPath,
		localKind: repository.localKind ?? null,
		localReady: repository.localReady ?? repository.localPath !== null,
		...(repository.localCandidates === undefined ? {} : {localCandidates: repository.localCandidates}),
		private: repository.private,
		archived: repository.archived,
		fork: repository.fork,
		writable: false,
		git: null,
		busy: false,
		scannedAt: null,
		report: repository,
		deferRules: [],
		excludeRules: [],
		globalExcludeRules: [],
		configuration: repository.configuration ?? null,
	};
}

function staticState(root: string, owner: string, generatedAt: string, repositories: readonly FleetRepository[]): StaticDashboardState {
	return {
		version: 1,
		root,
		owner,
		generatedAt,
		repositories: repositories.map(staticRepository),
		jobs: [],
	};
}

function renderStaticDashboard(options: {
	readonly title: string;
	readonly meta: string;
	readonly capabilities: DashboardCapabilities;
	readonly state: StaticDashboardState;
}): string {
	return renderDashboardShell({
		title: options.title,
		heading: options.title,
		capabilities: options.capabilities,
		meta: options.meta,
		generatedAt: options.state.generatedAt,
		embedded: {capabilities: options.capabilities, state: options.state},
	});
}

function localRepository(report: Report, root: string): FleetRepository {
	const findings = report.findings;
	const updates = findings.filter(({status}) => status === 'update').length;
	const review = findings.filter(({status}) => status === 'manual' || status === 'unsupported').length;
	const blocked = findings.filter(({status}) => status === 'blocked').length;
	const deferred = findings.filter(({status}) => status === 'deferred').length;
	const outdated = findings.filter(({status}) => status !== 'linked' && status !== 'unsupported' && status !== 'acknowledged').length;
	const blocking = blockingProblems(report.problems);
	const status = repositoryStatus(report.projects.length, findings, blocking.length);
	const unsupported = [...new Set(blocking.map(({project}) => project))]
		.filter((path) => !report.projects.some((project) => project.path === path || project.workspace === path))
		.map((path): FleetProject => ({
			path,
			manager: null,
			workspace: null,
			lockfile: null,
			verify: null,
			status: 'unsupported',
		}));
	const projects: readonly FleetProject[] = [
		...report.projects.map((project) => ({...project, status: 'supported' as const})),
		...unsupported,
	].sort((left, right) => left.path.localeCompare(right.path, 'en'));
	return {
		name: basename(root) || root,
		url: '',
		localPath: root,
		localKind: 'configured',
		localReady: true,
		private: false,
		archived: false,
		fork: false,
		defaultBranch: '',
		pushedAt: null,
		commit: null,
		latestRelease: null,
		checks: 'none',
		deployment: null,
		status,
		reason: null,
		totals: {
			projects: report.projects.length,
			outdated,
			eligible: updates,
			review,
			blocked,
			deferred,
			linked: findings.filter(({status: state}) => state === 'linked').length,
			unsupported: findings.filter(({status: state}) => state === 'unsupported').length,
			problems: blocking.length,
		},
		projects,
		findings,
		problems: report.problems,
		warnings: [],
	};
}

/** Renders the interactive dashboard for a single-checkout `check --html` report. */
export function renderLocalDashboard(report: Report, root: string): string {
	const owner = basename(root) || root;
	const state = staticState(root, owner, new Date().toISOString(), [localRepository(report, root)]);
	return renderStaticDashboard({
		title: 'Dependency maintenance report',
		meta: `${owner} · ${root}`,
		capabilities: staticLocalDashboardCapabilities,
		state,
	});
}

/** Renders the self-contained interactive browser dashboard for a fleet scan. */
export function renderFleetDashboard(report: FleetReport): string {
	const state = staticState(report.owner, report.owner, report.generatedAt, report.repositories);
	return renderStaticDashboard({
		title: 'Dependency maintenance dashboard',
		meta: report.owner,
		capabilities: staticFleetDashboardCapabilities,
		state,
	});
}

/** Kept for callers that need the synthetic single-checkout repository shape. */
export function localDashboardRepository(report: Report, root: string): FleetRepository {
	return localRepository(report, root);
}
