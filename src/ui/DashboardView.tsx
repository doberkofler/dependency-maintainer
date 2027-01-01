import {type RefObject} from 'react';

import {dashboardCliBlockReason} from '../dashboardModel.js';
import {type DashboardCapabilities, type DashboardState} from '../dashboardTypes.js';
import {applyRepositoryFilters, compareRepositories, inactiveRepositoryCount, type SortDirection} from '../browser/model.js';
import {
	selectableFindings,
	selectedPayloads as selectedPayloadsFromModel,
	selectionKey,
	updateSelections as computeEligibleSelections,
	visibleCompatibleCount,
	type SelectedFinding,
	type UpdateSelection,
} from '../browser/selection.js';
import {
	DashboardInteractionContext,
	DashboardRenderContextValue,
	type DashboardInteraction,
	type DashboardRenderContext,
} from './context.js';
import {
	Filters,
	FleetMeta,
	Metrics,
	RepositoriesTable,
	RepositoryDrawer,
	ResultBar,
	SelectionToolbar,
	TopActions,
} from './DashboardChrome.js';
import {
	ModalBody,
	modalCancelLabel,
	modalConfirmLabel,
	modalDanger,
	modalHasConfirm,
	modalTitle,
	type DashboardModalState,
	type ExclusionsModal,
} from './Dialogs.js';
import {OperationProgress} from './OperationViews.js';
import {CopyProvider, type CopyResult} from './primitives.js';

const EMPTY_STATE: DashboardState = {
	version: 1,
	root: '',
	owner: '',
	generatedAt: '',
	repositories: [],
	jobs: [],
};

export type DashboardFilterState = {
	readonly query: string;
	readonly status: string;
	readonly git: string;
	readonly showInactive: boolean;
	readonly hiddenColumns: ReadonlySet<string>;
	readonly sortKey: string;
	readonly sortDirection: SortDirection;
	readonly showLinked: boolean;
	readonly projectExpansion: ReadonlyMap<string, boolean>;
};

export type DashboardViewCallbacks = {
	readonly onQuery: (value: string) => void;
	readonly onStatus: (value: string) => void;
	readonly onGit: (value: string) => void;
	readonly onShowInactive: (value: boolean) => void;
	readonly onMetric: (metric: string) => void;
	readonly onClearFilters: () => void;
	readonly onToggleColumn: (column: string, visible: boolean) => void;
	readonly onSelectAll: (checked: boolean) => void;
	readonly onSelectFleet: () => void;
	readonly onSelectCompatible: () => void;
	readonly onUpdateAll: () => void;
	readonly onUpdateFleet: () => void;
	readonly onUpdateSelected: () => void;
	readonly onRefreshChanged: () => void;
	readonly onToggleRefreshMenu: () => void;
	readonly onRefreshAll: () => void;
	readonly onCloseDrawer: () => void;
	readonly onModalCancel: () => void;
	readonly onModalConfirm: () => void;
	readonly onModalUpdate: (modal: DashboardModalState) => void;
	readonly onModalPreviewExclusions: (modal: ExclusionsModal) => void;
	readonly copyText: (text: string) => Promise<CopyResult>;
};

export type DashboardViewProps = {
	readonly capabilities: DashboardCapabilities;
	readonly state: DashboardState | null;
	readonly selected: ReadonlyMap<string, SelectedFinding>;
	readonly notice: {readonly text: string; readonly kind?: string} | null;
	readonly connection: {readonly text: string; readonly className: string};
	readonly heading: string;
	readonly initialMeta: string;
	readonly repositoriesHeading?: string;
	readonly filters: DashboardFilterState;
	readonly refreshMenuOpen: boolean;
	readonly drawerRepository: string | null;
	readonly modal: DashboardModalState | null;
	readonly modalError: string;
	readonly modalBusy: boolean;
	readonly now: number;
	readonly interaction: DashboardInteraction;
	readonly callbacks: DashboardViewCallbacks;
	readonly refreshToggleRef?: RefObject<HTMLButtonElement | null>;
	readonly drawerCloseRef?: RefObject<HTMLButtonElement | null>;
	readonly modalBodyRef?: RefObject<HTMLDivElement | null>;
	readonly modalConfirmRef?: RefObject<HTMLButtonElement | null>;
};

export function DashboardView({
	capabilities,
	state,
	selected,
	notice,
	connection,
	heading,
	initialMeta,
	repositoriesHeading,
	filters,
	refreshMenuOpen,
	drawerRepository,
	modal,
	modalError,
	modalBusy,
	now,
	interaction,
	callbacks,
	refreshToggleRef,
	drawerCloseRef,
	modalBodyRef,
	modalConfirmRef,
}: DashboardViewProps) {
	const activeJobs = state ? state.jobs.filter((job) => job.status === 'queued' || job.status === 'running') : [];
	const visibleRepositories = state
		? applyRepositoryFilters(
				state,
				{
					query: filters.query,
					status: filters.status,
					git: filters.git,
					showInactive: filters.showInactive,
				},
				(repo) => computeEligibleSelections(state, capabilities, repo.name).length > 0,
			).sort((left, right) => compareRepositories(left, right, filters.sortKey, filters.sortDirection))
		: [];
	const visibleNames = new Set(visibleRepositories.map((repo) => repo.name));
	const allSelectable = selectableEntriesFor(state, capabilities);
	const visibleSelectable = selectableEntriesFor(state ? {...state, repositories: visibleRepositories} : null, capabilities);
	const selectedList = [...selected.values()];
	const selectedVisibleCount = visibleSelectable.filter((entry) => selected.has(entry.key)).length;
	const allSelected = visibleSelectable.length > 0 && selectedVisibleCount === visibleSelectable.length;
	const indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < visibleSelectable.length;
	const hiddenSelected = selectedList.filter((item) => !visibleNames.has(item.repository)).length;
	const fleetUpdates = computeEligibleSelections(state, capabilities);
	const visibleUpdates = fleetUpdates.filter((item) => visibleNames.has(item.repository));
	const selectedEligible = selectedEligibleUpdatesFor(state, capabilities, selectedList);
	const payload = selectedList.length ? selectedPayloadsFor(state, selected) : [];
	const blockedReason = payload.length ? dashboardCliBlockReason(payload) : '';
	const requiringReview = selectedList.filter((item) => item.status !== 'update').length;
	const hints: string[] = [];
	if (requiringReview > 0) {
		hints.push(
			capabilities.applyUpdates
				? 'Manual-review selections are included in AI prompts but are not applied by Update selected.'
				: 'Manual-review selections are included in AI prompts; CLI commands require update findings.',
		);
	}
	if (blockedReason) {
		hints.push(blockedReason);
	}
	const activeFilters = Boolean(filters.query.trim()) || filters.status !== 'all' || filters.git !== 'all';
	const refreshBusy = state
		? state.jobs.some(
				(job) => (job.status === 'queued' || job.status === 'running') && job.kind === 'refresh' && job.repositoryNames.length > 1,
			)
		: false;
	const lastFinished = state
		? state.jobs
				.map((job) => job.finishedAt)
				.filter((value): value is string => Boolean(value))
				.sort()
				.at(-1)
		: undefined;
	const renderContext: DashboardRenderContext = {
		capabilities,
		state: state ?? EMPTY_STATE,
		selected,
		showLinked: filters.showLinked,
		projectExpansion: filters.projectExpansion,
		searchQuery: filters.query,
		activeJobs,
	};
	const visibleCompatible = state ? visibleCompatibleCount(state, capabilities, visibleRepositories) : 0;
	const copy = callbacks.copyText;
	return (
		<CopyProvider copy={copy}>
			<DashboardInteractionContext.Provider value={interaction}>
				<DashboardRenderContextValue.Provider value={renderContext}>
					<main>
						<header className="topbar">
							<div className="brand">
								<span className="brand-mark" aria-hidden="true">
									<svg
										viewBox="0 0 24 24"
										width="21"
										height="21"
										fill="none"
										stroke="currentColor"
										strokeWidth="2"
										strokeLinecap="round"
										strokeLinejoin="round"
									>
										<path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z"></path>
										<path d="m3 12 9 4.5 9-4.5"></path>
										<path d="m3 16.5 9 4.5 9-4.5"></path>
									</svg>
								</span>
								<div className="brand-copy">
									<h1>{heading}</h1>
									<div className="page-status">
										<p id="page-meta" className="page-meta">
											{state ? (
												<FleetMeta
													state={state}
													activeCount={activeJobs.length}
													lastFinished={lastFinished}
													live={capabilities.observeJobs}
												/>
											) : (
												initialMeta
											)}
										</p>
										<p id="connection" className={connection.className}>
											{connection.text}
										</p>
									</div>
								</div>
							</div>
							<TopActions
								capabilities={capabilities}
								state={state}
								refreshBusy={refreshBusy}
								refreshMenuOpen={refreshMenuOpen}
								hasActiveFilters={activeFilters}
								fleetUpdateCount={fleetUpdates.length}
								visibleUpdateCount={visibleUpdates.length}
								onRefresh={callbacks.onRefreshChanged}
								onToggleMenu={callbacks.onToggleRefreshMenu}
								onRefreshAll={callbacks.onRefreshAll}
								onUpdateAll={callbacks.onUpdateAll}
								onUpdateFleet={callbacks.onUpdateFleet}
								toggleRef={refreshToggleRef ?? {current: null}}
							/>
						</header>
						<Metrics
							capabilities={capabilities}
							state={state}
							query={filters.query}
							status={filters.status}
							git={filters.git}
							onMetric={callbacks.onMetric}
						/>
						<SelectionToolbar
							capabilities={capabilities}
							showReadyCount={state !== null && capabilities.applyUpdates}
							selectedCount={selectedList.length}
							hiddenSelected={hiddenSelected}
							eligibleCount={selectedEligible.length}
							requiringReview={requiringReview}
							blockedReason={blockedReason}
							hints={hints}
							visibleCompatibleCount={visibleCompatible}
							payload={payload}
							onSelectCompatible={callbacks.onSelectCompatible}
							onUpdateSelected={callbacks.onUpdateSelected}
						/>
						<Filters
							capabilities={capabilities}
							query={filters.query}
							status={filters.status}
							git={filters.git}
							showInactive={filters.showInactive}
							inactiveCount={inactiveRepositoryCount(state)}
							onSearch={callbacks.onQuery}
							onStatus={callbacks.onStatus}
							onGit={callbacks.onGit}
							onShowInactive={callbacks.onShowInactive}
						/>
						<ResultBar
							state={state}
							visibleCount={visibleRepositories.length}
							activeFilters={activeFilters}
							selectAllLabel={activeFilters ? 'Select visible' : 'Select all'}
							selectAllChecked={allSelected}
							selectAllIndeterminate={indeterminate}
							selectAllDisabled={visibleSelectable.length === 0}
							selectFleetHidden={!activeFilters}
							selectFleetDisabled={allSelectable.length === 0}
							allSelectableCount={allSelectable.length}
							hiddenColumns={filters.hiddenColumns}
							onSelectAll={callbacks.onSelectAll}
							onSelectFleet={callbacks.onSelectFleet}
							onClearFilters={callbacks.onClearFilters}
							onToggleColumn={callbacks.onToggleColumn}
						/>
						{capabilities.observeJobs ? (
							<section
								id="operation-progress"
								className="operation-progress"
								role="status"
								aria-live="polite"
								hidden={activeJobs.length === 0}
							>
								{activeJobs.length > 0 ? <OperationProgress jobs={activeJobs} now={now} /> : null}
							</section>
						) : null}
						<div
							id="notice"
							className={`notice${notice?.text ? (notice.kind ? ` ${notice.kind}` : '') : ''}`}
							role="status"
							aria-live="polite"
						>
							{notice?.text ?? ''}
						</div>
						<section className="repositories-section" aria-labelledby="repositories-title">
							<div className="section-heading">
								<h2 id="repositories-title">{repositoriesHeading ?? 'Repositories'}</h2>
							</div>
							<RepositoriesTable
								state={state}
								visibleRepositories={visibleRepositories}
								sortKey={filters.sortKey}
								sortDirection={filters.sortDirection}
								hiddenColumns={filters.hiddenColumns}
							/>
						</section>
					</main>
					<RepositoryDrawer
						state={state}
						capabilities={capabilities}
						repositoryName={drawerRepository}
						closeButtonRef={drawerCloseRef ?? {current: null}}
						onClose={callbacks.onCloseDrawer}
					/>
					<div
						id="modal"
						className="modal"
						role="dialog"
						aria-modal="true"
						aria-labelledby="modal-title"
						hidden={modal === null}
						onClick={(event) => {
							if (event.target === event.currentTarget) {
								callbacks.onModalCancel();
							}
						}}
					>
						<div className="modal-card">
							<div className="modal-header">
								<h2 id="modal-title">{modal ? modalTitle(modal) : ''}</h2>
								<button type="button" id="modal-cancel" onClick={callbacks.onModalCancel}>
									{modal ? modalCancelLabel(modal) : 'Close'}
								</button>
							</div>
							<div id="modal-body" ref={modalBodyRef}>
								{modal ? (
									<ModalBody
										modal={modal}
										state={state}
										onUpdate={callbacks.onModalUpdate}
										onPreview={callbacks.onModalPreviewExclusions}
									/>
								) : null}
							</div>
							<p id="modal-error" className="modal-error" role="alert" hidden={!modalError}>
								{modalError}
							</p>
							<div className="modal-actions">
								<button
									type="button"
									id="modal-confirm"
									className={modal && modalDanger(modal) ? 'danger' : 'primary'}
									hidden={!modal || !modalHasConfirm(modal)}
									disabled={modalBusy}
									ref={modalConfirmRef}
									onClick={callbacks.onModalConfirm}
								>
									{modal ? modalConfirmLabel(modal) : 'Confirm'}
								</button>
							</div>
						</div>
					</div>
				</DashboardRenderContextValue.Provider>
			</DashboardInteractionContext.Provider>
		</CopyProvider>
	);
}

type SelectableEntry = {
	readonly repo: NonNullable<DashboardState['repositories'][number]>;
	readonly finding: ReturnType<typeof selectableFindings>[number];
	readonly key: string;
};

function selectableEntriesFor(state: DashboardState | null, capabilities: DashboardCapabilities): readonly SelectableEntry[] {
	if (!state) {
		return [];
	}
	return state.repositories.flatMap((repo) =>
		selectableFindings(repo, capabilities).map((finding) => ({
			repo,
			finding,
			key: selectionKey(repo.name, finding.id, finding.target || null),
		})),
	);
}

function selectedEligibleUpdatesFor(
	state: DashboardState | null,
	capabilities: DashboardCapabilities,
	selected: readonly SelectedFinding[],
): readonly UpdateSelection[] {
	const eligible = new Map(
		computeEligibleSelections(state, capabilities).map((item) => [selectionKey(item.repository, item.id, item.target), item]),
	);
	return selected
		.map((item) => eligible.get(selectionKey(item.repository, item.id, item.target)))
		.filter((item): item is UpdateSelection => item !== undefined);
}

function selectedPayloadsFor(state: DashboardState | null, selected: ReadonlyMap<string, SelectedFinding>) {
	return selectedPayloadsFromModel(state, selected);
}
