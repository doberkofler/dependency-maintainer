/** Pure dashboard state and presentation policy shared by live and static modes. */

import {statusLabels} from '../dashboardModel.js';
import {
	type DashboardFleetStatus,
	type DashboardGitReadiness,
	type DashboardJob,
	type DashboardProblem,
	type DashboardProject,
	type DashboardReport,
	type DashboardRepository,
	type DashboardState,
} from '../dashboardTypes.js';

export type RepositoryFilters = {
	readonly query: string;
	readonly status: string;
	readonly git: string;
	readonly showInactive: boolean;
};

export type SortDirection = 'asc' | 'desc';

export type WorkingCopyCell = {
	readonly label: string;
	readonly kind: string;
	readonly title: string;
};

export function problemSeverity(problem: DashboardProblem): DashboardProblem['severity'] {
	return problem.severity || 'error';
}

export function blockingProblems(report: DashboardReport | null | undefined): readonly DashboardProblem[] {
	return (report?.problems ?? []).filter((problem) => problemSeverity(problem) !== 'info');
}

export function blockingProblemCount(report: DashboardReport | null | undefined): number {
	return blockingProblems(report).length;
}

export function suggestedExclusionPath(project: string): string {
	const parts = project.split('/').filter(Boolean);
	const marker = parts.findIndex((part) => ['fixtures', '__fixtures__', 'testdata', 'examples', 'templates'].includes(part));
	return marker >= 0 ? parts.slice(0, marker + 1).join('/') : parts.join('/');
}

export function suggestedExclusions(report: DashboardReport): readonly {
	readonly path: string;
	readonly count: number;
	readonly reasons: readonly string[];
}[] {
	const groups = new Map<string, {path: string; count: number; reasons: string[]}>();
	for (const problem of blockingProblems(report)) {
		if (!problem.project || problem.project === '.') {
			continue;
		}
		const path = suggestedExclusionPath(problem.project);
		if (!path) {
			continue;
		}
		const entry = groups.get(path) ?? {path, count: 0, reasons: []};
		entry.count += 1;
		const reason = problem.message || 'Discovery problem';
		if (!entry.reasons.includes(reason)) {
			entry.reasons.push(reason);
		}
		groups.set(path, entry);
	}
	return [...groups.values()].sort((left, right) => right.count - left.count || left.path.localeCompare(right.path));
}

export function formatTime(value: string | null | undefined): string {
	return value ? `${value.replace('T', ' ').slice(0, 16)} UTC` : 'never';
}

export function attentionRepo(repo: DashboardRepository): boolean {
	const report = repo.report;
	return Boolean(
		report && (report.status === 'error' || report.status === 'updates' || report.status === 'review' || report.checks === 'failure'),
	);
}

export function gitReady(repo: DashboardRepository | null | undefined): boolean {
	return !repo?.git || repo.git.ready;
}

export function gitBlocker(repo: DashboardRepository): string {
	const git = repo.git;
	if (!git || git.ready || repo.report?.status === 'skipped') {
		return '';
	}
	return [git.reason, git.suggestion].filter(Boolean).join(' ') || git.summary || 'Git working copy is not ready.';
}

export function gitStatusTitle(git: DashboardGitReadiness): string {
	const parts: string[] = [];
	if (git.reason) {
		parts.push(git.reason);
	}
	if (git.suggestion) {
		parts.push(git.suggestion);
	}
	if (parts.length === 0 && git.untracked > 0) {
		parts.push(`${git.untracked} ${git.untracked === 1 ? 'untracked file' : 'untracked files'}; updates leave untracked files untouched.`);
	}
	if (parts.length === 0) {
		parts.push(`Working tree is clean and synchronized with ${git.upstream || 'the upstream branch'}.`);
	}
	return parts.join(' ');
}

export function projectProblemsFor(
	report: DashboardReport | null | undefined,
	project: DashboardProject | undefined,
): readonly DashboardProblem[] {
	if (!report) {
		return [];
	}
	const workspace = project?.workspace;
	return report.problems.filter(
		(problem) => problemSeverity(problem) !== 'info' && (problem.project === project?.path || (workspace && problem.project === workspace)),
	);
}

export function projectStatus(
	report: DashboardReport | null | undefined,
	project: DashboardProject | undefined,
): DashboardFleetStatus | 'pending' | 'unknown' {
	if (!report) {
		return 'pending';
	}
	if (!project) {
		return 'unknown';
	}
	if (project.status === 'unsupported') {
		return 'unsupported';
	}
	if (projectProblemsFor(report, project).length > 0) {
		return 'error';
	}
	const findings = report.findings.filter((finding) => finding.project === project.path);
	if (findings.some((finding) => finding.status === 'update')) {
		return 'updates';
	}
	if (findings.some((finding) => finding.status === 'manual' || finding.status === 'unsupported')) {
		return 'review';
	}
	return 'clean';
}

export function repositoryHasProjectRows(repo: DashboardRepository | null | undefined): boolean {
	const projects = repo?.report?.projects ?? [];
	return projects.length > 0 && !(projects.length === 1 && projects[0]?.path === '.');
}

export function projectsExpanded(repo: DashboardRepository, searchQuery: string, projectExpansion: ReadonlyMap<string, boolean>): boolean {
	if (!repositoryHasProjectRows(repo)) {
		return false;
	}
	const known = projectExpansion.get(repo.name);
	if (known !== undefined) {
		return known;
	}
	return Boolean(searchQuery.trim());
}

export function inactiveRepositoryCount(state: DashboardState | null): number {
	if (!state) {
		return 0;
	}
	return state.repositories.filter((repo) => {
		const status = repo.report ? repo.report.status : 'pending';
		return status === 'skipped' || status === 'unsupported';
	}).length;
}

export function workingCopyCell(repo: DashboardRepository): WorkingCopyCell {
	if (!repo.localPath) {
		return {label: 'None', kind: 'muted', title: 'No working copy available'};
	}
	if (repo.localKind === 'managed') {
		return repo.localReady
			? {label: 'Managed', kind: 'managed', title: repo.localPath}
			: {label: 'On demand', kind: 'muted', title: `A local working copy will be created automatically on first update. ${repo.localPath}`};
	}
	if (repo.localKind === 'duplicate') {
		return {label: 'Duplicate', kind: 'missing', title: (repo.localCandidates || [repo.localPath]).join(', ')};
	}
	if (repo.localKind === 'discovered') {
		return {label: 'Discovered', kind: 'discovered', title: repo.localPath};
	}
	if (repo.localKind === 'configured' && !repo.localReady) {
		return {label: 'Missing', kind: 'missing', title: repo.localPath};
	}
	return {label: 'Local', kind: 'local', title: repo.localPath};
}

export function counts(repo: DashboardRepository): string {
	const report = repo.report;
	if (!report) {
		return 'Not scanned yet';
	}
	const review = report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length;
	const blocked = report.findings.filter((finding) => finding.status === 'blocked').length;
	const deferred = report.findings.filter((finding) => finding.status === 'deferred').length;
	const parts: string[] = [];
	if (report.totals.eligible > 0) {
		parts.push(`${report.totals.eligible} update${report.totals.eligible === 1 ? '' : 's'}`);
	}
	if (review > 0) {
		parts.push(`${review} review${review === 1 ? '' : 's'}`);
	}
	if (blocked > 0) {
		parts.push(`${blocked} waiting for compatibility`);
	}
	if (deferred > 0) {
		parts.push(`${deferred} deferred`);
	}
	const blockingCount = blockingProblemCount(report);
	if (blockingCount > 0) {
		parts.push(`${blockingCount} problem${blockingCount === 1 ? '' : 's'}`);
	}
	return parts.join(' · ') || statusLabels[report.status];
}

export function matchesGitFilter(repo: DashboardRepository, filter: string): boolean {
	if (!filter || filter === 'all') {
		return true;
	}
	const git = repo.git;
	if (filter === 'attention') {
		return Boolean(git && !git.ready);
	}
	if (!git) {
		return false;
	}
	if (filter === 'untracked') {
		return git.untracked > 0;
	}
	if (filter === 'uncommitted') {
		return git.staged + git.modified > 0;
	}
	if (filter === 'unpushed') {
		return git.ahead > 0;
	}
	if (filter === 'behind') {
		return git.behind > 0;
	}
	if (filter === 'diverged') {
		return git.ahead > 0 && git.behind > 0;
	}
	if (filter === 'clean') {
		return git.ready && git.untracked === 0 && git.staged === 0 && git.modified === 0;
	}
	return true;
}

export function repositorySortValue(repo: DashboardRepository, key: string): string | number {
	const report = repo.report;
	const findings = report ? report.findings : [];
	if (key === 'status') {
		const status = report ? report.status : 'pending';
		return status === 'pending' ? 'pending' : statusLabels[status];
	}
	if (key === 'updates') {
		return report ? report.totals.eligible : -1;
	}
	if (key === 'attention') {
		const review = findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length;
		return review + (report ? blockingProblemCount(report) : 0);
	}
	if (key === 'release') {
		return report?.latestRelease?.tag ?? '';
	}
	if (key === 'branch') {
		return repo.git?.branch ?? report?.defaultBranch ?? '';
	}
	if (key === 'git') {
		const git = repo.git;
		return git ? `${git.ready ? 'ready ' : 'blocked '}${git.summary || git.state || ''}` : '';
	}
	if (key === 'ci') {
		return report && report.checks !== 'none' ? report.checks : '';
	}
	if (key === 'workingCopy') {
		return workingCopyCell(repo).label;
	}
	return repo.name;
}

export function compareRepositories(
	left: DashboardRepository,
	right: DashboardRepository,
	sortKey: string,
	direction: SortDirection,
): number {
	const leftValue = repositorySortValue(left, sortKey);
	const rightValue = repositorySortValue(right, sortKey);
	let comparison =
		typeof leftValue === 'number' && typeof rightValue === 'number'
			? leftValue - rightValue
			: String(leftValue).localeCompare(String(rightValue));
	if (comparison === 0) {
		comparison = left.name.localeCompare(right.name);
	} else if (direction === 'desc') {
		comparison = -comparison;
	}
	return comparison;
}

export function applyRepositoryFilters(
	state: DashboardState,
	filters: RepositoryFilters,
	isReady: (repo: DashboardRepository) => boolean,
): DashboardRepository[] {
	const query = filters.query.trim().toLowerCase();
	const filter = filters.status;
	const gitFilter = filters.git;
	const showInactiveRepositories = filters.showInactive || filter === 'skipped' || filter === 'unsupported';
	return state.repositories.filter((repo) => {
		const report = repo.report;
		const status = report ? report.status : 'pending';
		if (!showInactiveRepositories && (status === 'skipped' || status === 'unsupported')) {
			return false;
		}
		let statusMatch = true;
		const projectStatuses = report ? report.projects.map((project) => projectStatus(report, project)) : [];
		if (filter === 'ready') {
			statusMatch = isReady(repo);
		} else if (filter === 'blocked') {
			statusMatch = Boolean(report && report.findings.some((finding) => finding.status === 'blocked'));
		} else if (filter === 'attention') {
			statusMatch = attentionRepo(repo) || projectStatuses.some((value) => ['updates', 'review', 'error'].includes(value));
		} else if (filter !== 'all') {
			statusMatch = status === filter || projectStatuses.includes(filter as DashboardFleetStatus);
		}
		if (!statusMatch || !matchesGitFilter(repo, gitFilter)) {
			return false;
		}
		if (!query) {
			return true;
		}
		const text = [
			repo.name,
			report?.reason ?? '',
			...(report ? report.projects.map((project) => `${project.path} ${project.manager ?? ''} ${project.status}`) : []),
			...(report ? report.findings.map((finding) => `${finding.package} ${finding.project}`) : []),
			...(report ? report.problems.map((problem) => `${problem.project} ${problem.message}`) : []),
		]
			.join(' ')
			.toLowerCase();
		return text.includes(query);
	});
}

export function repositoryOperationLogs(job: DashboardJob, repoName: string): readonly string[] {
	return (job.logs || []).filter((line) => line.startsWith(`${repoName}:`) || line.startsWith(`! ${repoName}:`));
}

export function jobLifecycleRank(job: DashboardJob): number {
	if (job.status === 'queued') {
		return 0;
	}
	return job.status === 'running' ? 1 : 2;
}

export function jobSnapshotSupersedes(incoming: DashboardJob, current: DashboardJob): boolean {
	const rankDifference = jobLifecycleRank(incoming) - jobLifecycleRank(current);
	if (rankDifference !== 0) {
		return rankDifference > 0;
	}
	const incomingCompleted = incoming.progress?.completed || 0;
	const currentCompleted = current.progress?.completed || 0;
	if (incomingCompleted !== currentCompleted) {
		return incomingCompleted > currentCompleted;
	}
	const incomingLogs = incoming.logs?.length || 0;
	const currentLogs = current.logs?.length || 0;
	return incomingLogs >= currentLogs;
}

export function activityLabel(repo: DashboardRepository, activeJobs: readonly DashboardJob[]): string {
	if (!repo.busy) {
		return '';
	}
	for (const job of activeJobs) {
		const active = job.progress.active || [];
		if (active.includes(repo.name)) {
			return job.kind === 'update' ? 'Updating…' : 'Scanning…';
		}
	}
	for (const job of activeJobs) {
		if (job.status === 'running' && job.kind === 'refresh' && job.progress.active && job.progress.active.length > 0) {
			continue;
		}
		if (job.repositoryNames.includes(repo.name)) {
			return job.kind === 'update' ? 'Queued update' : 'Queued';
		}
	}
	return 'Busy';
}

export function updateBlockers(repo: DashboardRepository, activeJobs: readonly DashboardJob[]): readonly string[] {
	const blockers: string[] = [];
	const report = repo.report;
	const activity = activityLabel(repo, activeJobs);
	if (activity) {
		blockers.push(`Operation in progress: ${activity}`);
	}
	if (!report) {
		if (!activity) {
			blockers.push('Waiting for the repository scan.');
		}
		return blockers;
	}
	if (report.status === 'skipped') {
		blockers.push(report.reason || 'Skipped by configuration.');
		return blockers;
	}
	if (!repo.writable) {
		blockers.push('Read-only: no writable local working copy.');
		return blockers;
	}
	const gitBlockerText = gitBlocker(repo);
	if (gitBlockerText) {
		blockers.push(gitBlockerText);
	}
	const blockingCount = blockingProblemCount(report);
	if (blockingCount > 0) {
		blockers.push(
			`${blockingCount} blocking diagnostic${blockingCount === 1 ? '' : 's'}. Resolve the issue or exclude unrelated directories below.`,
		);
	}
	const ready = report.findings.filter((finding) => finding.status === 'update').length;
	if (blockers.length === 0 && ready === 0) {
		const review = report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length;
		if (review > 0) {
			blockers.push(`No automatic updates are ready: ${review} dependenc${review === 1 ? 'y requires' : 'ies require'} review.`);
		}
	}
	return blockers;
}
