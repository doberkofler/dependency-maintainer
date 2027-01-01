/** Selection policy and clipboard payload construction for dashboard findings. */

import {findingLine, selectionPayload, type DashboardSelection} from '../dashboardModel.js';
import {type DashboardCapabilities, type DashboardFinding, type DashboardRepository, type DashboardState} from '../dashboardTypes.js';
import {blockingProblemCount, gitReady} from './model.js';

export type SelectedFinding = {
	readonly repository: string;
	readonly id: string;
	readonly target: string | null;
	readonly status: 'update' | 'manual';
	readonly package: string;
};

export type UpdateSelection = {
	readonly repository: string;
	readonly id: string;
	readonly target: string;
};

export function selectionKey(repository: string, id: string, target: string | null | undefined): string {
	return JSON.stringify([repository, id, target || null]);
}

export function repoByName(state: DashboardState, name: string | undefined): DashboardRepository | undefined {
	return state.repositories.find((repo) => repo.name === name);
}

export function findingFor(state: DashboardState, repository: string | undefined, id: string | undefined): DashboardFinding | undefined {
	const repo = repoByName(state, repository);
	return repo?.report?.findings.find((finding) => finding.id === id);
}

export function isSelectableStatus(finding: DashboardFinding): finding is DashboardFinding & {readonly status: 'update' | 'manual'} {
	return finding.status === 'update' || finding.status === 'manual';
}

export function selectableFindings(
	repo: DashboardRepository | null | undefined,
	capabilities: DashboardCapabilities,
): readonly (DashboardFinding & {readonly status: 'update' | 'manual'})[] {
	if (!capabilities.selectFindings || !repo?.report || !gitReady(repo)) {
		return [];
	}
	return repo.report.findings.filter(isSelectableStatus);
}

export function selectionFor(
	repo: DashboardRepository,
	finding: DashboardFinding & {readonly status: 'update' | 'manual'},
): SelectedFinding {
	return {repository: repo.name, id: finding.id, target: finding.target || null, status: finding.status, package: finding.package};
}

export function updateSelections(
	state: DashboardState | null,
	capabilities: DashboardCapabilities,
	repoName?: string,
): readonly UpdateSelection[] {
	if (!capabilities.applyUpdates || !state) {
		return [];
	}
	return state.repositories
		.filter((item) => repoName === undefined || item.name === repoName)
		.filter((item) => item.writable && !item.busy && gitReady(item) && Boolean(item.report) && blockingProblemCount(item.report) === 0)
		.flatMap((item) =>
			(item.report?.findings ?? [])
				.filter(
					(finding): finding is DashboardFinding & {readonly status: 'update'; readonly target: string} =>
						finding.status === 'update' && typeof finding.target === 'string' && finding.target.length > 0,
				)
				.map((finding) => ({repository: item.name, id: finding.id, target: finding.target})),
		);
}

export function payloadFor(state: DashboardState | null, item: SelectedFinding): DashboardSelection | null {
	if (!state) {
		return null;
	}
	const repo = repoByName(state, item.repository);
	const finding = repo?.report?.findings.find((candidate) => candidate.id === item.id);
	if (!repo || !finding || !repo.report) {
		return null;
	}
	if (!isSelectableStatus(finding)) {
		return null;
	}
	const project = repo.report.projects.find((entry) => entry.path === finding.project);
	const normalizedRepo = {
		name: repo.name,
		url: repo.url,
		localPath: repo.localPath,
		...(repo.localKind === null ? {} : {localKind: repo.localKind}),
		localReady: repo.localReady,
		defaultBranch: repo.report.defaultBranch || '',
	};
	return selectionPayload(normalizedRepo, project, finding, findingLine(finding));
}

export function selectedPayloads(
	state: DashboardState | null,
	selected: ReadonlyMap<string, SelectedFinding>,
): readonly DashboardSelection[] {
	return [...selected.values()].map((item) => payloadFor(state, item)).filter((item): item is DashboardSelection => item !== null);
}

export function isCliCompatible(
	state: DashboardState | null,
	capabilities: DashboardCapabilities,
	repo: DashboardRepository,
	finding: DashboardFinding,
): boolean {
	if (finding.status !== 'update' || repo.localPath === null) {
		return false;
	}
	if (!capabilities.applyUpdates) {
		return true;
	}
	return updateSelections(state, capabilities, repo.name).some((item) => item.id === finding.id);
}

export function visibleCompatibleCount(
	state: DashboardState | null,
	capabilities: DashboardCapabilities,
	visibleRepositories: readonly DashboardRepository[],
): number {
	let count = 0;
	for (const repo of visibleRepositories) {
		if (capabilities.applyUpdates) {
			const ids = new Set(updateSelections(state, capabilities, repo.name).map((item) => item.id));
			count += (repo.report?.findings ?? []).filter((finding) => finding.status === 'update' && ids.has(finding.id)).length;
		} else {
			count += (repo.report?.findings ?? []).filter((finding) => isCliCompatible(state, capabilities, repo, finding)).length;
		}
	}
	return count;
}
