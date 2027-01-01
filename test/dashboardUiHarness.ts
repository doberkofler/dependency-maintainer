/// <reference lib="dom" />

import {createElement, Fragment, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

import {liveDashboardCapabilities} from '../src/dashboardModel.js';
import {type DashboardCapabilities, type DashboardJob, type DashboardRepository, type DashboardState} from '../src/dashboardTypes.js';
import {
	DashboardInteractionContext,
	DashboardRenderContextValue,
	type ConfirmUpdateSelection,
	type DashboardInteraction,
	type DashboardRenderContext,
} from '../src/ui/context.js';
import {UpdateConfirmationBody} from '../src/ui/Dialogs.js';
import {OperationProgress, RepositoryOperation} from '../src/ui/OperationViews.js';
import {ProjectRow, RepositoryDetail, RepositoryRow, RepositoryDetailsPanel, TableHeader} from '../src/ui/RepositoryViews.js';
import {suggestedExclusions} from '../src/browser/model.js';
import {selectableFindings, type SelectedFinding, updateSelections} from '../src/browser/selection.js';

const noop = (): void => undefined;

export const noopInteraction: DashboardInteraction = {
	openDetails: noop,
	toggleProjects: noop,
	sortBy: noop,
	refreshRepository: noop,
	openUpdateConfirmation: noop,
	updateOne: noop,
	openExclude: noop,
	manageExclusions: noop,
	editExclude: noop,
	removeExclude: noop,
	previewExclusions: noop,
	showChanges: noop,
	cancelJob: noop,
	retryJob: noop,
	diagnoseFailure: noop,
	diagnoseRepository: noop,
	setShowLinked: noop,
	selectRepository: noop,
	selectFinding: noop,
};

export function baseState(overrides: Partial<DashboardState> = {}): DashboardState {
	return {
		version: 1,
		root: '/work',
		owner: 'owner',
		generatedAt: '2026-12-30T08:37:21.221Z',
		repositories: [],
		jobs: [],
		...overrides,
	};
}

export function repositoryContext(
	repo: DashboardRepository,
	options: {
		readonly jobs?: readonly DashboardJob[];
		readonly capabilities?: DashboardCapabilities;
		readonly selected?: ReadonlyMap<string, SelectedFinding>;
		readonly showLinked?: boolean;
		readonly projectExpansion?: ReadonlyMap<string, boolean>;
		readonly searchQuery?: string;
	} = {},
): DashboardRenderContext {
	const state = baseState({repositories: [repo], jobs: options.jobs ?? []});
	const activeJobs = state.jobs.filter((job) => job.status === 'queued' || job.status === 'running');
	return {
		capabilities: options.capabilities ?? liveDashboardCapabilities,
		state,
		selected: options.selected ?? new Map(),
		showLinked: options.showLinked ?? false,
		projectExpansion: options.projectExpansion ?? new Map(),
		searchQuery: options.searchQuery ?? '',
		activeJobs,
	};
}

export function renderWithContext(context: DashboardRenderContext, child: ReactNode): string {
	return renderToStaticMarkup(
		createElement(
			DashboardInteractionContext.Provider,
			{value: noopInteraction},
			createElement(DashboardRenderContextValue.Provider, {value: context}, child),
		),
	);
}

export function renderRepositoryRow(repo: DashboardRepository, jobs: readonly DashboardJob[] = []): string {
	const context = repositoryContext(repo, {jobs});
	return renderWithContext(context, createElement(RepositoryRow, {repo, context}));
}

export function renderRepository(
	repo: DashboardRepository,
	jobs: readonly DashboardJob[] = [],
	options: {readonly selected?: ReadonlyMap<string, SelectedFinding>; readonly showLinked?: boolean} = {},
): string {
	const context = repositoryContext(repo, {...options, jobs});
	return renderWithContext(context, createElement(RepositoryDetail, {repo}));
}

export function renderRepositoryDetails(repo: DashboardRepository, jobs: readonly DashboardJob[] = []): string {
	const capabilities = liveDashboardCapabilities;
	const context = repositoryContext(repo, {jobs, capabilities});
	return renderWithContext(context, createElement(RepositoryDetailsPanel, {repo, jobs, capabilities}));
}

export function renderRepositoryOperationFor(
	repo: DashboardRepository,
	jobs: readonly DashboardJob[],
	capabilities: DashboardCapabilities = liveDashboardCapabilities,
): string {
	const context = repositoryContext(repo, {jobs, capabilities});
	return renderWithContext(context, createElement(RepositoryOperation, {repo, jobs, capabilities}));
}

export function projectRows(
	repo: DashboardRepository,
	options: {
		readonly projectExpansion?: ReadonlyMap<string, boolean>;
		readonly searchQuery?: string;
		readonly showLinked?: boolean;
		readonly jobs?: readonly DashboardJob[];
	} = {},
): string {
	const context = repositoryContext(repo, options);
	const expanded =
		repo.report &&
		repo.report.projects.length > 0 &&
		!(repo.report.projects.length === 1 && repo.report.projects[0]?.path === '.') &&
		(context.projectExpansion.get(repo.name) ?? Boolean(context.searchQuery.trim()));
	if (!expanded || !repo.report) {
		return '';
	}
	return renderWithContext(
		context,
		createElement(Fragment, null, ...repo.report.projects.map((project) => createElement(ProjectRow, {key: project.path, repo, project}))),
	);
}

export function renderProgress(job: DashboardJob, now = Date.now()): string {
	const context = repositoryContext(
		{
			name: 'progress',
			url: '',
			localPath: null,
			localKind: null,
			localReady: false,
			private: false,
			archived: false,
			fork: false,
			writable: false,
			git: null,
			busy: false,
			scannedAt: null,
			releasesCheckedAt: null,
			report: null,
			deferRules: [],
			excludeRules: [],
			globalExcludeRules: [],
			configuration: null,
		},
		{jobs: [job]},
	);
	return renderWithContext(context, createElement(OperationProgress, {jobs: [job], now}));
}

export function renderTable(
	repos: readonly DashboardRepository[],
	hidden: readonly string[] = [],
	options: {
		readonly selected?: ReadonlyMap<string, SelectedFinding>;
		readonly projectExpansion?: ReadonlyMap<string, boolean>;
		readonly searchQuery?: string;
	} = {},
): string {
	const capabilities = liveDashboardCapabilities;
	const state = baseState({repositories: repos});
	const activeJobs = state.jobs.filter((job) => job.status === 'queued' || job.status === 'running');
	const context: DashboardRenderContext = {
		capabilities,
		state,
		selected: options.selected ?? new Map(),
		showLinked: false,
		projectExpansion: options.projectExpansion ?? new Map(),
		searchQuery: options.searchQuery ?? '',
		activeJobs,
	};
	const hiddenClass = hidden.map((key) => ` hide-${key}`).join('');
	const rows = repos.flatMap((repo) => {
		const projectRowsElements =
			repo.report &&
			repo.report.projects.length > 0 &&
			!(repo.report.projects.length === 1 && repo.report.projects[0]?.path === '.') &&
			(context.projectExpansion.get(repo.name) ?? Boolean(context.searchQuery.trim()))
				? repo.report.projects.map((project) => createElement(ProjectRow, {key: `${repo.name}:${project.path}`, repo, project}))
				: [];
		return [createElement(RepositoryRow, {key: repo.name, repo, context}), ...projectRowsElements];
	});
	return renderWithContext(
		context,
		createElement(
			'div',
			{className: 'repo-table-scroll'},
			createElement(
				'table',
				{className: `repo-table${hiddenClass}`},
				createElement('thead', null, createElement(TableHeader, {sortKey: 'name', direction: 'asc'})),
				createElement('tbody', null, ...rows),
			),
		),
	);
}

export function renderUpdateConfirmation(state: DashboardState, selections: readonly ConfirmUpdateSelection[]): string {
	return renderToStaticMarkup(createElement(UpdateConfirmationBody, {state, selections}));
}

export function selectionCount(repo: DashboardRepository): number {
	return updateSelections(baseState({repositories: [repo]}), liveDashboardCapabilities, repo.name).length;
}

export function selectableCount(repo: DashboardRepository): number {
	return selectableFindings(repo, liveDashboardCapabilities).length;
}

export {suggestedExclusions, updateSelections};
