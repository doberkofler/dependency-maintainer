import {useEffect, useRef, type RefObject} from 'react';

import {dashboardCommands, dashboardPrompt, type DashboardSelection} from '../dashboardModel.js';
import {type DashboardCapabilities, type DashboardRepository, type DashboardState} from '../dashboardTypes.js';
import {formatTime, repositoryHasProjectRows} from '../browser/model.js';
import {useDashboardRenderContext, type DashboardRenderContext} from './context.js';
import {CopyControl, CopyLabeledButton, SearchIcon} from './primitives.js';
import {ProjectRow, RepositoryDetail, RepositoryRow, TableHeader} from './RepositoryViews.js';
import {RepositoryOperation} from './OperationViews.js';

export const COLUMN_KEYS = ['release', 'branch', 'git', 'ci', 'workingCopy'] as const;

export function FleetMeta({
	state,
	activeCount,
	lastFinished,
	live,
}: {
	readonly state: DashboardState;
	readonly activeCount: number;
	readonly lastFinished: string | undefined;
	readonly live: boolean;
}) {
	const owner = (
		<span className="copyable">
			<span>{state.owner}</span>
			<CopyControl value={state.owner} label={`Copy owner ${state.owner}`} />
		</span>
	);
	const root = (
		<span className="copyable">
			<span>{state.root}</span>
			<CopyControl value={state.root} label={`Copy scan root ${state.root}`} />
		</span>
	);
	const config =
		state.configPath && state.configPath.length > 0 ? (
			<>
				{' · '}
				<span className="muted">Configuration</span>{' '}
				<span className="copyable">
					<code>{state.configPath}</code>
					<CopyControl value={state.configPath} label={`Copy fleet configuration path ${state.configPath}`} />
				</span>
			</>
		) : null;
	if (live) {
		const status = activeCount > 0 ? ' · scanning in progress' : ' · all scans complete';
		const last = lastFinished ? ` · last operation ${formatTime(lastFinished)}` : '';
		return (
			<>
				{owner} · {root}
				{status}
				{last}
				{config}
			</>
		);
	}
	const suffix = state.root && state.root !== state.owner ? <> · {root}</> : null;
	return (
		<>
			{owner}
			{suffix} · generated {formatTime(state.generatedAt)}
			{config}
		</>
	);
}

export function TopActions({
	capabilities,
	state,
	refreshBusy,
	refreshMenuOpen,
	hasActiveFilters,
	fleetUpdateCount,
	visibleUpdateCount,
	onRefresh,
	onToggleMenu,
	onRefreshAll,
	onUpdateAll,
	onUpdateFleet,
	toggleRef,
}: {
	readonly capabilities: DashboardCapabilities;
	readonly state: DashboardState | null;
	readonly refreshBusy: boolean;
	readonly refreshMenuOpen: boolean;
	readonly hasActiveFilters: boolean;
	readonly fleetUpdateCount: number;
	readonly visibleUpdateCount: number;
	readonly onRefresh: () => void;
	readonly onToggleMenu: () => void;
	readonly onRefreshAll: () => void;
	readonly onUpdateAll: () => void;
	readonly onUpdateFleet: () => void;
	readonly toggleRef: RefObject<HTMLButtonElement | null>;
}) {
	if (!capabilities.refreshRepositories && !capabilities.applyUpdates) {
		return (
			<div className="top-actions">
				<span className="readonly-note">Offline report · read-only · copy prompts or commands to apply changes locally</span>
			</div>
		);
	}
	return (
		<div className="top-actions">
			<div className="refresh-group">
				<div className="refresh-split">
					<button
						type="button"
						id="refresh-changed"
						title="Rescan repositories whose local files or remote branch changed since the last scan. Unchanged repositories are skipped without a release lookup."
						disabled={refreshBusy}
						onClick={onRefresh}
					>
						Rescan changed inputs
					</button>
					<button
						type="button"
						id="refresh-toggle"
						aria-label="More rescan and release-check options"
						aria-haspopup="menu"
						aria-expanded={refreshMenuOpen ? 'true' : 'false'}
						disabled={refreshBusy}
						ref={toggleRef}
						onClick={(event) => {
							event.stopPropagation();
							onToggleMenu();
						}}
					>
						▾
					</button>
					<div id="refresh-menu" className="refresh-menu" role="menu" hidden={!refreshMenuOpen}>
						<button type="button" id="refresh-all" role="menuitem" disabled={refreshBusy} onClick={onRefreshAll}>
							Check all for new releases
						</button>
						<small>
							Reloads the repository list and rescans every repository, including remote changes and newly published dependency releases.
						</small>
					</div>
				</div>
				<small className="refresh-help">
					Rescan changed inputs checks local and remote changes only; unchanged repositories skip release lookups. Use Check all for new
					releases to query every repository for newly published versions.
				</small>
			</div>
			<button type="button" id="update-all" className="primary" disabled={visibleUpdateCount === 0} onClick={onUpdateAll}>
				{state
					? hasActiveFilters
						? `Update visible (${String(visibleUpdateCount)})`
						: `Update all (${String(fleetUpdateCount)})`
					: 'Update all'}
			</button>
			<button type="button" id="update-whole-fleet" hidden={!hasActiveFilters} disabled={fleetUpdateCount === 0} onClick={onUpdateFleet}>
				Update whole fleet ({String(fleetUpdateCount)})
			</button>
		</div>
	);
}

export function Metrics({
	capabilities,
	state,
	query,
	status,
	git,
	onMetric,
}: {
	readonly capabilities: DashboardCapabilities;
	readonly state: DashboardState | null;
	readonly query: string;
	readonly status: string;
	readonly git: string;
	readonly onMetric: (metric: string) => void;
}) {
	const reports = (state?.repositories ?? [])
		.map((repo) => repo.report)
		.filter((report): report is NonNullable<typeof report> => Boolean(report));
	const findings = reports.flatMap((report) => report.findings);
	const repositories = state?.repositories ?? [];
	const readyCount = capabilities.applyUpdates
		? repositories.flatMap((repo) =>
				(repo.report?.findings ?? []).filter(
					(finding) =>
						finding.status === 'update' &&
						typeof finding.target === 'string' &&
						finding.target.length > 0 &&
						repo.writable &&
						!repo.busy &&
						Boolean(repo.git?.ready ?? true) &&
						(repo.report?.problems ?? []).filter((problem) => (problem.severity || 'error') !== 'info').length === 0,
				),
			).length
		: 0;
	const values = {
		repositories: repositories.length,
		ready: readyCount,
		updates: findings.filter((finding) => finding.status === 'update').length,
		review: findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length,
		blocked: findings.filter((finding) => finding.status === 'blocked').length,
		errors: reports.filter((report) => report.status === 'error').length,
		gitBlocked: repositories.filter((repo) => repo.git && !repo.git.ready).length,
	};
	const pressed = (metric: string): boolean => {
		if (query.trim()) {
			return false;
		}
		if (metric === 'all') {
			return status === 'all' && git === 'all';
		}
		if (metric === 'git') {
			return status === 'all' && git === 'attention';
		}
		if (['ready', 'updates', 'review', 'blocked', 'errors'].includes(metric)) {
			return git === 'all' && status === (metric === 'errors' ? 'error' : metric);
		}
		return false;
	};
	const button = (metric: string, label: string, value: number, countId: string) => (
		<button
			type="button"
			className="metric"
			data-metric={metric}
			aria-pressed={pressed(metric) ? 'true' : 'false'}
			onClick={() => onMetric(metric)}
		>
			<span className="metric-label">{label}</span>
			<strong id={countId} className="metric-count">
				{String(value)}
			</strong>
		</button>
	);
	return (
		<section className="overview" aria-label="Overview">
			{button('all', 'Repositories', values.repositories, 'metric-repositories')}
			{capabilities.applyUpdates ? button('ready', 'Ready to update', values.ready, 'metric-ready') : null}
			{button('updates', 'Compatible updates', values.updates, 'metric-updates')}
			{button('review', 'Manual review', values.review, 'metric-review')}
			{button('blocked', 'Waiting for compatibility', values.blocked, 'metric-blocked')}
			{button('errors', 'Scan errors', values.errors, 'metric-errors')}
			{capabilities.inspectChanges ? button('git', 'Git blocked', values.gitBlocked, 'metric-git-blocked') : null}
		</section>
	);
}

export function SelectionToolbar({
	capabilities,
	showReadyCount,
	selectedCount,
	hiddenSelected,
	eligibleCount,
	requiringReview,
	blockedReason,
	hints,
	visibleCompatibleCount,
	payload,
	onSelectCompatible,
	onUpdateSelected,
}: {
	readonly capabilities: DashboardCapabilities;
	readonly showReadyCount: boolean;
	readonly selectedCount: number;
	readonly hiddenSelected: number;
	readonly eligibleCount: number;
	readonly requiringReview: number;
	readonly blockedReason: string;
	readonly hints: readonly string[];
	readonly visibleCompatibleCount: number;
	readonly payload: readonly DashboardSelection[];
	readonly onSelectCompatible: () => void;
	readonly onUpdateSelected: () => void;
}) {
	const warningParts: string[] = [];
	if (requiringReview > 0) {
		warningParts.push(`${String(requiringReview)} ${requiringReview === 1 ? 'requires review' : 'require review'}`);
	}
	if (blockedReason) {
		warningParts.push('CLI commands unavailable');
	}
	const count =
		`${String(selectedCount)} selected` +
		(hiddenSelected > 0 ? ` · ${String(hiddenSelected)} outside current view` : '') +
		(showReadyCount ? ` · ${String(eligibleCount)} ready to update` : '');
	return (
		<div className="toolbar-slot">
			<section className="toolbar" aria-label="Update selection" hidden={selectedCount === 0}>
				<div className="selection-row">
					<div className="selection-summary">
						<span id="selection-count" role="status" aria-live="polite">
							{count}
						</span>
					</div>
					<details
						id="selection-details"
						className="selection-details"
						hidden={warningParts.length === 0}
						key={warningParts.length ? 'warning' : 'empty'}
					>
						<summary id="selection-summary">{warningParts.join(' · ')}</summary>
						<p id="selection-hint" className="selection-hint" role="status" aria-live="polite">
							{selectedCount ? hints.join(' ') : ''}
						</p>
					</details>
					<div className="selection-actions">
						<button type="button" id="select-cli-compatible" disabled={visibleCompatibleCount === 0} onClick={onSelectCompatible}>
							Select CLI-compatible updates
						</button>
						{capabilities.applyUpdates ? (
							<>
								<button type="button" id="update-selected" className="primary" disabled={eligibleCount === 0} onClick={onUpdateSelected}>
									Update selected
								</button>
								<span className="action-divider" aria-hidden="true"></span>
							</>
						) : null}
						<CopyLabeledButton
							id="copy-ai-prompt"
							value=""
							text="Copy AI prompt"
							label="Copy AI prompt"
							title="Copy the selected dependency updates as an AI prompt"
							ariaLabel="Copy AI prompt"
							disabled={selectedCount === 0}
							onCopy={() => dashboardPrompt(payload)}
						/>
						<CopyLabeledButton
							id="copy-cli-commands"
							value=""
							text="Copy CLI commands (--apply: update, commit & push)"
							label="Copy CLI commands (--apply: update, commit & push)"
							title="Copies update --apply commands that update dependencies, commit, and push"
							ariaLabel="Copy CLI commands (--apply: update, commit & push)"
							disabled={payload.length === 0 || blockedReason !== ''}
							onCopy={() => dashboardCommands(payload)}
						/>
					</div>
				</div>
			</section>
		</div>
	);
}

export function Filters({
	capabilities,
	query,
	status,
	git,
	showInactive,
	inactiveCount,
	onSearch,
	onStatus,
	onGit,
	onShowInactive,
}: {
	readonly capabilities: DashboardCapabilities;
	readonly query: string;
	readonly status: string;
	readonly git: string;
	readonly showInactive: boolean;
	readonly inactiveCount: number;
	readonly onSearch: (value: string) => void;
	readonly onStatus: (value: string) => void;
	readonly onGit: (value: string) => void;
	readonly onShowInactive: (value: boolean) => void;
}) {
	if (!capabilities.filterRepositories) {
		return null;
	}
	return (
		<section className="filters" aria-label="Repository filters">
			<label className="search-field">
				<SearchIcon />
				<input
					type="search"
					id="repo-search"
					placeholder="Search repositories, projects, or packages…"
					aria-label="Search repositories, projects, or packages"
					value={query}
					onChange={(event) => onSearch(event.currentTarget.value)}
				/>
			</label>
			<label className="filter-field">
				<span>Status</span>
				<select id="repo-status" value={status} onChange={(event) => onStatus(event.currentTarget.value)}>
					<option value="all">All repositories</option>
					{capabilities.applyUpdates ? <option value="ready">Ready to update</option> : null}
					<option value="attention">Requiring attention</option>
					<option value="updates">Updates available</option>
					<option value="review">Needs review</option>
					<option value="blocked">Waiting for compatibility</option>
					<option value="error">Scan errors</option>
					<option value="clean">Up to date</option>
					<option value="unsupported">No npm/pnpm project</option>
					<option value="skipped">Skipped</option>
				</select>
			</label>
			{capabilities.inspectChanges ? (
				<label className="filter-field">
					<span>Git status</span>
					<select id="repo-git-status" value={git} onChange={(event) => onGit(event.currentTarget.value)}>
						<option value="all">All Git states</option>
						<option value="attention">Git needs attention</option>
						<option value="untracked">Untracked files</option>
						<option value="uncommitted">Uncommitted changes</option>
						<option value="unpushed">Unpushed commits</option>
						<option value="behind">Behind upstream</option>
						<option value="diverged">Diverged</option>
						<option value="clean">Clean</option>
					</select>
				</label>
			) : null}
			<label className="toggle-label">
				<input
					type="checkbox"
					id="show-inactive"
					checked={showInactive}
					onChange={(event) => onShowInactive(event.currentTarget.checked)}
				/>{' '}
				<span>
					Show skipped and unsupported repositories{' '}
					<span id="hidden-repository-count" className="muted">
						({String(inactiveCount)})
					</span>
				</span>
			</label>
		</section>
	);
}

export function ResultBar({
	state,
	visibleCount,
	activeFilters,
	selectAllLabel,
	selectAllChecked,
	selectAllIndeterminate,
	selectAllDisabled,
	selectFleetHidden,
	selectFleetDisabled,
	allSelectableCount,
	hiddenColumns,
	onSelectAll,
	onSelectFleet,
	onClearFilters,
	onToggleColumn,
}: {
	readonly state: DashboardState | null;
	readonly visibleCount: number;
	readonly activeFilters: boolean;
	readonly selectAllLabel: string;
	readonly selectAllChecked: boolean;
	readonly selectAllIndeterminate: boolean;
	readonly selectAllDisabled: boolean;
	readonly selectFleetHidden: boolean;
	readonly selectFleetDisabled: boolean;
	readonly allSelectableCount: number;
	readonly hiddenColumns: ReadonlySet<string>;
	readonly onSelectAll: (checked: boolean) => void;
	readonly onSelectFleet: () => void;
	readonly onClearFilters: () => void;
	readonly onToggleColumn: (column: string, visible: boolean) => void;
}) {
	const selectAllRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (selectAllRef.current) {
			selectAllRef.current.indeterminate = selectAllIndeterminate;
		}
	}, [selectAllIndeterminate]);
	return (
		<div className="result-bar">
			<label className="select-all-control">
				<input
					ref={selectAllRef}
					type="checkbox"
					id="select-all-updates"
					checked={selectAllChecked}
					disabled={selectAllDisabled}
					onChange={(event) => onSelectAll(event.currentTarget.checked)}
				/>{' '}
				<span id="select-all-label">{selectAllLabel}</span>
			</label>
			<span id="repository-result-count" role="status" aria-live="polite">
				Showing {String(visibleCount)} of {String(state?.repositories.length ?? 0)} repositories
			</span>
			<button type="button" id="clear-filters" hidden={!activeFilters} disabled={!activeFilters} onClick={onClearFilters}>
				Clear filters
			</button>
			<button type="button" id="select-whole-fleet" hidden={selectFleetHidden} disabled={selectFleetDisabled} onClick={onSelectFleet}>
				Select whole fleet ({String(allSelectableCount)})
			</button>
			<details id="column-picker" className="column-picker">
				<summary>Columns</summary>
				<div className="column-menu" role="group" aria-label="Visible repository columns">
					<label>
						<input
							type="checkbox"
							data-column="release"
							checked={!hiddenColumns.has('release')}
							onChange={(event) => onToggleColumn('release', event.currentTarget.checked)}
						/>{' '}
						Release
					</label>
					<label>
						<input
							type="checkbox"
							data-column="branch"
							checked={!hiddenColumns.has('branch')}
							onChange={(event) => onToggleColumn('branch', event.currentTarget.checked)}
						/>{' '}
						Branch
					</label>
					<label>
						<input
							type="checkbox"
							data-column="git"
							checked={!hiddenColumns.has('git')}
							onChange={(event) => onToggleColumn('git', event.currentTarget.checked)}
						/>{' '}
						Git status
					</label>
					<label>
						<input
							type="checkbox"
							data-column="ci"
							checked={!hiddenColumns.has('ci')}
							onChange={(event) => onToggleColumn('ci', event.currentTarget.checked)}
						/>{' '}
						CI
					</label>
					<label>
						<input
							type="checkbox"
							data-column="workingCopy"
							checked={!hiddenColumns.has('workingCopy')}
							onChange={(event) => onToggleColumn('workingCopy', event.currentTarget.checked)}
						/>{' '}
						Working copy
					</label>
				</div>
			</details>
		</div>
	);
}

export function RepositoriesTable({
	state,
	visibleRepositories,
	sortKey,
	sortDirection,
	hiddenColumns,
}: {
	readonly state: DashboardState | null;
	readonly visibleRepositories: readonly DashboardRepository[];
	readonly sortKey: string;
	readonly sortDirection: 'asc' | 'desc';
	readonly hiddenColumns: ReadonlySet<string>;
}) {
	const context = useDashboardRenderContext();
	if (!state) {
		return (
			<div id="repositories" aria-label="Repositories">
				<p className="muted">Loading repositories…</p>
			</div>
		);
	}
	const hiddenClass = COLUMN_KEYS.filter((key) => hiddenColumns.has(key))
		.map((key) => ` hide-${key}`)
		.join('');
	return (
		<div id="repositories" aria-label="Repositories">
			{visibleRepositories.length ? (
				<div className="repo-table-scroll">
					<table className={`repo-table${hiddenClass}`}>
						<thead>
							<TableHeader sortKey={sortKey} direction={sortDirection} />
						</thead>
						<tbody>
							{visibleRepositories.map((repo) => {
								const projects = shouldShowProjectRows(repo, context) ? (repo.report?.projects ?? []) : [];
								return <RepoRows key={repo.name} repo={repo} projects={projects} />;
							})}
						</tbody>
					</table>
				</div>
			) : (
				<p className="muted">
					{state.repositories.length === 0 ? 'No repositories were found.' : 'No repositories match the current filters.'}
				</p>
			)}
		</div>
	);
}

function shouldShowProjectRows(repo: DashboardRepository, context: DashboardRenderContext): boolean {
	return repositoryHasProjectRows(repo) && (context.projectExpansion.get(repo.name) ?? Boolean(context.searchQuery.trim()));
}

function RepoRows({
	repo,
	projects,
}: {
	readonly repo: DashboardRepository;
	readonly projects: NonNullable<DashboardRepository['report']>['projects'];
}) {
	const context = useDashboardRenderContext();
	return (
		<>
			<RepositoryRow repo={repo} context={context} />
			{projects.map((project) => (
				<ProjectRow key={`${repo.name}:project:${project.path}`} repo={repo} project={project} />
			))}
		</>
	);
}

export function RepositoryDrawer({
	state,
	capabilities,
	repositoryName,
	closeButtonRef,
	onClose,
}: {
	readonly state: DashboardState | null;
	readonly capabilities: DashboardCapabilities;
	readonly repositoryName: string | null;
	readonly closeButtonRef: RefObject<HTMLButtonElement | null>;
	readonly onClose: () => void;
}) {
	const repo = repositoryName ? state?.repositories.find((candidate) => candidate.name === repositoryName) : undefined;
	return (
		<div id="repository-drawer" className="drawer" hidden={repositoryName === null}>
			<div id="drawer-backdrop" className="drawer-backdrop" onClick={onClose}></div>
			<aside className="drawer-panel" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
				<header className="drawer-header">
					<div>
						<p className="drawer-eyebrow">Repository details</p>
						<h2 id="drawer-title">{repo?.name ?? ''}</h2>
					</div>
					<button type="button" id="drawer-close" aria-label="Close repository details" ref={closeButtonRef} onClick={onClose}>
						×
					</button>
				</header>
				<div id="drawer-body" className="drawer-body">
					{repo && state ? (
						<>
							<RepositoryOperation repo={repo} jobs={state.jobs} capabilities={capabilities} />
							<RepositoryDetail repo={repo} />
						</>
					) : (
						<p className="muted">Loading repository details…</p>
					)}
				</div>
			</aside>
		</div>
	);
}
