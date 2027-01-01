/** Browser entry point for the live dashboard and self-contained static reports. */

import {
	dashboardCliBlockReason,
	dashboardCommands,
	dashboardPrompt,
	liveDashboardCapabilities,
	type DashboardSelection,
} from '../dashboardModel.js';
import {
	type DashboardCapabilities,
	type DashboardJob,
	type DashboardRepository,
	type DashboardState,
	type EmbeddedDashboardState,
} from '../dashboardTypes.js';
import {
	datasetValue,
	detachedCheckbox,
	detachedInput,
	detachedSection,
	detachedSelect,
	formatElapsed,
	formatEta,
	optionalElement,
	persistBooleanPreference,
	persistHiddenColumnsPreference,
	readBooleanPreference,
	readHiddenColumnsPreference,
	requireElement,
	replaceContainerHtml,
} from './dom.js';
import {
	applyRepositoryFilters,
	compareRepositories,
	formatTime,
	gitReady,
	inactiveRepositoryCount,
	jobSnapshotSupersedes,
	projectsExpanded,
	repositoryOperationLogs,
	suggestedExclusions,
	type SortDirection,
} from './model.js';
import {
	projectRows as projectRowsHtml,
	renderOperationProgress as renderOperationProgressHtml,
	renderRepository as renderRepositoryHtml,
	renderRepositoryOperation,
	renderRepositoryRow as renderRepositoryRowHtml,
	renderTableHeader,
	type DashboardRenderContext,
} from './render.js';
import {
	findingFor,
	isCliCompatible,
	isSelectableStatus,
	repoByName as findRepoByName,
	selectedPayloads,
	selectableFindings,
	selectionFor,
	selectionKey,
	updateSelections as computeUpdateSelections,
	visibleCompatibleCount,
	type SelectedFinding,
	type UpdateSelection,
} from './selection.js';

type ModalAction = () => Promise<void> | void;

type ExcludePreview = {
	readonly current: {readonly projects: number; readonly problems: number};
	readonly projected: {readonly projects: number; readonly problems: number};
	readonly removedProjects: readonly string[];
	readonly remainingProblems: readonly {readonly project: string; readonly message: string}[];
};

function isEmbeddedDashboardState(value: unknown): value is EmbeddedDashboardState {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const record = value as {readonly capabilities?: unknown; readonly state?: unknown};
	if (typeof record.capabilities !== 'object' || record.capabilities === null) {
		return false;
	}
	return typeof record.state === 'object' && record.state !== null;
}

function readEmbeddedState(): EmbeddedDashboardState | null {
	const element = optionalElement<HTMLScriptElement>('#dashboard-data');
	const text = element?.textContent?.trim();
	if (!text) {
		return null;
	}
	const parsed: unknown = JSON.parse(text);
	if (!isEmbeddedDashboardState(parsed)) {
		throw new Error('The embedded dashboard state is malformed.');
	}
	return parsed;
}

const tokenMeta = optionalElement<HTMLMetaElement>('meta[name="dashboard-token"]');
const token = tokenMeta?.content ?? '';
const embedded = readEmbeddedState();
const capabilities: DashboardCapabilities = embedded?.capabilities ?? liveDashboardCapabilities;

const repositoriesEl = requireElement<HTMLElement>('#repositories');
const noticeEl = requireElement<HTMLElement>('#notice');
const connectionEl = requireElement<HTMLElement>('#connection');
const operationProgressEl = optionalElement<HTMLElement>('#operation-progress') ?? detachedSection();
operationProgressEl.hidden = true;
const showInactiveInput = optionalElement<HTMLInputElement>('#show-inactive') ?? detachedCheckbox(true);
const hiddenRepositoryCount = optionalElement<HTMLElement>('#hidden-repository-count') ?? document.createElement('span');
const showInactivePreferenceKey = 'dependency-maintainer.showInactiveRepositories';
const drawer = requireElement<HTMLElement>('#repository-drawer');
const drawerTitle = requireElement<HTMLElement>('#drawer-title');
const drawerBody = requireElement<HTMLElement>('#drawer-body');
const drawerClose = requireElement<HTMLButtonElement>('#drawer-close');
const drawerBackdrop = requireElement<HTMLElement>('#drawer-backdrop');
const modal = requireElement<HTMLElement>('#modal');
const modalTitle = requireElement<HTMLElement>('#modal-title');
const modalBody = requireElement<HTMLElement>('#modal-body');
const modalError = requireElement<HTMLElement>('#modal-error');
const modalConfirm = requireElement<HTMLButtonElement>('#modal-confirm');
const modalCancel = requireElement<HTMLButtonElement>('#modal-cancel');
const searchInput = optionalElement<HTMLInputElement>('#repo-search') ?? detachedInput('');
const statusFilter = optionalElement<HTMLSelectElement>('#repo-status') ?? detachedSelect('all');
const gitStatusFilter = optionalElement<HTMLSelectElement>('#repo-git-status') ?? detachedSelect('all');
const selectAll = optionalElement<HTMLInputElement>('#select-all-updates');
const selectAllLabel = optionalElement<HTMLElement>('#select-all-label');
const selectFleet = optionalElement<HTMLButtonElement>('#select-whole-fleet');
const selectCompatible = optionalElement<HTMLButtonElement>('#select-cli-compatible');
const selectionCount = optionalElement<HTMLElement>('#selection-count');
const selectionDetails = optionalElement<HTMLDetailsElement>('#selection-details');
const selectionSummary = optionalElement<HTMLElement>('#selection-summary');
const selectionHint = optionalElement<HTMLElement>('#selection-hint');
const updateSelected = optionalElement<HTMLButtonElement>('#update-selected');
const updateAll = optionalElement<HTMLButtonElement>('#update-all');
const updateFleet = optionalElement<HTMLButtonElement>('#update-whole-fleet');
const toolbarEl = requireElement<HTMLElement>('.toolbar');
const overviewEl = requireElement<HTMLElement>('.overview');
const repositoryCountEl = optionalElement<HTMLElement>('#repository-result-count');
const clearFiltersButton = optionalElement<HTMLButtonElement>('#clear-filters');
const columnPicker = optionalElement<HTMLDetailsElement>('#column-picker');
const refreshSplit = optionalElement<HTMLElement>('.refresh-split');
const refreshChanged = optionalElement<HTMLButtonElement>('#refresh-changed');
const refreshToggle = optionalElement<HTMLButtonElement>('#refresh-toggle');
const refreshMenu = optionalElement<HTMLElement>('#refresh-menu');
const refreshAll = optionalElement<HTMLButtonElement>('#refresh-all');
const copyPrompt = optionalElement<HTMLButtonElement>('#copy-ai-prompt');
const copyCommands = optionalElement<HTMLButtonElement>('#copy-cli-commands');

let state: DashboardState | null = null;
let selected = new Map<string, SelectedFinding>();
const projectExpansion = new Map<string, boolean>();
let showLinked = false;
let showInactive = capabilities.filterRepositories ? readBooleanPreference(showInactivePreferenceKey) : true;
const columnKeys = ['release', 'branch', 'git', 'ci', 'workingCopy'];
const columnPreferenceKey = 'dependency-maintainer.hiddenColumns';
const hiddenColumns = readHiddenColumnsPreference(columnPreferenceKey, columnKeys);
let sortKey = 'name';
let sortDirection: SortDirection = 'asc';
let drawerRepositoryName: string | null = null;
let drawerReturnFocus: Element | null = null;
let modalAction: ModalAction | null = null;

showInactiveInput.checked = showInactive;
syncColumnPickerInputs();

function requireState(): DashboardState {
	if (!state) {
		throw new Error('Dashboard state is not loaded.');
	}
	return state;
}

function currentActiveJobs(): readonly DashboardJob[] {
	return state ? state.jobs.filter((job) => job.status === 'queued' || job.status === 'running') : [];
}

function currentRenderContext(): DashboardRenderContext {
	return {
		capabilities,
		state: requireState(),
		selected,
		showLinked,
		projectExpansion,
		searchQuery: searchInput.value || '',
		activeJobs: currentActiveJobs(),
	};
}

function forEachRepositoryElement(selector: string, callback: (element: HTMLElement) => void): void {
	for (const element of repositoriesEl.querySelectorAll<HTMLElement>(selector)) {
		callback(element);
	}
	if (drawerRepositoryName !== null) {
		for (const element of drawerBody.querySelectorAll<HTMLElement>(selector)) {
			callback(element);
		}
	}
}

function setNotice(text: string, kind?: string): void {
	noticeEl.textContent = text || '';
	noticeEl.className = `notice${kind ? ` ${kind}` : ''}`;
}

async function api<T>(path: string, options?: {readonly method?: string; readonly body?: unknown}): Promise<T> {
	const settings = options ?? {};
	const headers: Record<string, string> = {'x-dashboard-token': token};
	const init: RequestInit = {method: settings.method ?? 'GET', headers};
	if (settings.body !== undefined) {
		headers['content-type'] = 'application/json';
		init.body = JSON.stringify(settings.body);
	}
	const response = await fetch(path, init);
	const text = await response.text();
	let data: unknown = null;
	try {
		data = text ? JSON.parse(text) : null;
	} catch {
		data = null;
	}
	if (!response.ok) {
		let message = `Request failed (${String(response.status)}).`;
		if (typeof data === 'object' && data !== null && 'error' in data) {
			const error = (data as {readonly error?: unknown}).error;
			if (typeof error === 'string' && error.length > 0) {
				message = error;
			}
		}
		throw new Error(message);
	}
	return data as T;
}

function repoByName(name: string | undefined): DashboardRepository | undefined {
	return state ? findRepoByName(state, name) : undefined;
}

function findingForRepo(repository: string | undefined, id: string | undefined): ReturnType<typeof findingFor> {
	return state ? findingFor(state, repository, id) : undefined;
}

function selectedList(): readonly SelectedFinding[] {
	return [...selected.values()];
}

function hasActiveFilters(): boolean {
	return Boolean((searchInput.value || '').trim()) || statusFilter.value !== 'all' || (gitStatusFilter?.value ?? 'all') !== 'all';
}

function applyFilters(): readonly DashboardRepository[] {
	if (!state) {
		return [];
	}
	const visible = applyRepositoryFilters(
		state,
		{
			query: searchInput.value || '',
			status: statusFilter.value,
			git: gitStatusFilter.value || 'all',
			showInactive,
		},
		(repo) => updateSelections(repo).length > 0,
	);
	visible.sort((left, right) => compareRepositories(left, right, sortKey, sortDirection));
	return visible;
}

function visibleRepositoryNames(): ReadonlySet<string> {
	return new Set((applyFilters() || []).map((repo) => repo.name));
}

function visibleRepositories(): readonly DashboardRepository[] {
	const names = visibleRepositoryNames();
	return state ? state.repositories.filter((repo) => names.has(repo.name)) : [];
}

function visibleSelectableEntries(): readonly {
	readonly repo: DashboardRepository;
	readonly finding: ReturnType<typeof selectableFindings>[number];
}[] {
	return visibleRepositories().flatMap((repo) => selectableFindings(repo, capabilities).map((finding) => ({repo, finding})));
}

function updateSelections(repo?: DashboardRepository): readonly UpdateSelection[] {
	return computeUpdateSelections(state, capabilities, repo?.name);
}

function visibleUpdateSelections(): readonly UpdateSelection[] {
	const names = visibleRepositoryNames();
	return updateSelections().filter((item) => names.has(item.repository));
}

function setFindingsSelection(
	repo: DashboardRepository,
	findings: readonly ReturnType<typeof selectableFindings>[number][],
	checked: boolean,
): void {
	for (const finding of findings) {
		const key = selectionKey(repo.name, finding.id, finding.target || null);
		if (checked) {
			selected.set(key, selectionFor(repo, finding));
		} else {
			selected.delete(key);
		}
	}
}

function setVisibleFindingsSelection(checked: boolean): void {
	for (const entry of visibleSelectableEntries()) {
		setFindingsSelection(entry.repo, [entry.finding], checked);
	}
}

function selectCompatibleInView(): void {
	if (!state) {
		return;
	}
	const compatibleFindings = new Map<
		string,
		{readonly repo: DashboardRepository; readonly findings: Array<ReturnType<typeof selectableFindings>[number]>}
	>();
	for (const entry of visibleSelectableEntries()) {
		if (!isCliCompatible(state, capabilities, entry.repo, entry.finding)) {
			continue;
		}
		const group = compatibleFindings.get(entry.repo.name) ?? {repo: entry.repo, findings: []};
		group.findings.push(entry.finding);
		compatibleFindings.set(entry.repo.name, group);
	}
	for (const entry of visibleSelectableEntries()) {
		const keep = compatibleFindings.get(entry.repo.name)?.findings.includes(entry.finding) ?? false;
		setFindingsSelection(entry.repo, [entry.finding], keep);
	}
}

function selectWholeFleet(): void {
	if (!state) {
		return;
	}
	for (const repo of state.repositories) {
		setFindingsSelection(repo, selectableFindings(repo, capabilities), true);
	}
}

function pruneHiddenSelection(): void {
	if (!state) {
		return;
	}
	const names = visibleRepositoryNames();
	for (const [key, item] of selected) {
		if (!names.has(item.repository)) {
			selected.delete(key);
		}
	}
}

function handleFiltersChanged(): void {
	pruneHiddenSelection();
	renderRepositories();
	syncSelection();
}

function pruneSelection(): void {
	if (!state) {
		selected = new Map();
		return;
	}
	for (const [key, item] of selected) {
		const repo = repoByName(item.repository);
		const finding = repo?.report?.findings.find((candidate) => candidate.id === item.id);
		if (!repo || !gitReady(repo) || !finding || finding.status !== item.status || (finding.target || null) !== item.target) {
			selected.delete(key);
		}
	}
}

function selectedPayloadsForCurrentState(): readonly DashboardSelection[] {
	return selectedPayloads(state, selected);
}

function acceptQueuedJob(result: {readonly job?: DashboardJob}): void {
	if (!state || !result.job) {
		return;
	}
	const job = result.job;
	const current = state.jobs.find((item) => item.id === job.id);
	if (current && !jobSnapshotSupersedes(job, current)) {
		return;
	}
	state = {...state, jobs: [job, ...state.jobs.filter((item) => item.id !== job.id)]};
	render();
}

function escapeAttr(value: string): string {
	return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function renderRepository(repo: DashboardRepository): string {
	return renderRepositoryHtml(repo, currentRenderContext());
}

function renderRepositoryRow(repo: DashboardRepository): string {
	return renderRepositoryRowHtml(repo, currentRenderContext());
}

function projectRows(repo: DashboardRepository): string {
	return projectRowsHtml(repo, currentRenderContext());
}

function renderRepositoryDetails(repo: DashboardRepository): void {
	drawerTitle.textContent = repo.name;
	replaceContainerHtml(drawerBody, renderRepositoryOperation(repo, requireState().jobs) + renderRepository(repo));
}

function openRepositoryDetails(name: string, trigger?: Element | null): void {
	const repo = repoByName(name);
	if (!repo) {
		return;
	}
	drawerRepositoryName = name;
	drawerReturnFocus = trigger || document.activeElement || null;
	drawer.hidden = false;
	if (document.body) {
		document.body.classList.add('drawer-open');
	}
	renderRepositoryDetails(repo);
	syncSelection();
	drawerClose.focus();
}

function closeRepositoryDetails(): void {
	if (drawer.hidden) {
		return;
	}
	drawer.hidden = true;
	drawerRepositoryName = null;
	drawerBody.innerHTML = '';
	if (document.body) {
		document.body.classList.remove('drawer-open');
	}
	const returnFocus = drawerReturnFocus;
	drawerReturnFocus = null;
	if (returnFocus && 'focus' in returnFocus && typeof (returnFocus as HTMLElement).focus === 'function') {
		(returnFocus as HTMLElement).focus();
	}
}

function renderOperationProgress(): void {
	const active = capabilities.observeJobs ? currentActiveJobs() : [];
	if (active.length === 0) {
		operationProgressEl.hidden = true;
		replaceContainerHtml(operationProgressEl, '');
		return;
	}
	const now = Date.now();
	operationProgressEl.hidden = false;
	replaceContainerHtml(operationProgressEl, renderOperationProgressHtml(active, now));
}

function syncSelection(): void {
	if (!state) {
		return;
	}
	const allSelectable = state.repositories.flatMap((repo) =>
		selectableFindings(repo, capabilities).map((finding) => ({
			repo,
			finding,
			key: selectionKey(repo.name, finding.id, finding.target || null),
		})),
	);
	const visibleSelectable = visibleSelectableEntries().map((entry) => ({
		repo: entry.repo,
		finding: entry.finding,
		key: selectionKey(entry.repo.name, entry.finding.id, entry.finding.target || null),
	}));
	const totalSelected = visibleSelectable.filter((entry) => selected.has(entry.key)).length;
	if (selectAll) {
		selectAll.checked = visibleSelectable.length > 0 && totalSelected === visibleSelectable.length;
		selectAll.indeterminate = totalSelected > 0 && totalSelected < visibleSelectable.length;
		selectAll.disabled = visibleSelectable.length === 0;
	}
	if (selectAllLabel) {
		selectAllLabel.textContent = hasActiveFilters() ? 'Select visible' : 'Select all';
	}
	if (selectFleet) {
		selectFleet.hidden = !hasActiveFilters();
		selectFleet.textContent = `Select whole fleet (${String(allSelectable.length)})`;
		selectFleet.disabled = allSelectable.length === 0;
	}
	const list = selectedList();
	if (toolbarEl) {
		toolbarEl.hidden = list.length === 0;
	}
	const visibleNames = visibleRepositoryNames();
	const hiddenSelected = list.filter((item) => !visibleNames.has(item.repository)).length;
	const eligibleUpdates = selectedEligibleUpdates();
	if (selectionCount) {
		selectionCount.textContent =
			`${String(list.length)} selected` +
			(hiddenSelected > 0 ? ` · ${String(hiddenSelected)} outside current view` : '') +
			(capabilities.applyUpdates ? ` · ${String(eligibleUpdates.length)} ready to update` : '');
	}
	if (updateSelected) {
		updateSelected.disabled = eligibleUpdates.length === 0;
	}
	if (copyPrompt) {
		copyPrompt.disabled = list.length === 0;
	}
	const payload = selectedPayloadsForCurrentState();
	const blockedReason = payload.length ? dashboardCliBlockReason(payload) : '';
	if (selectCompatible) {
		const compatibleCount = visibleCompatibleCount(state, capabilities, visibleRepositories());
		selectCompatible.disabled = compatibleCount === 0;
	}
	const fleetUpdates = updateSelections();
	const visibleUpdates = visibleUpdateSelections();
	if (updateAll) {
		updateAll.textContent = hasActiveFilters()
			? `Update visible (${String(visibleUpdates.length)})`
			: `Update all (${String(fleetUpdates.length)})`;
		updateAll.disabled = visibleUpdates.length === 0;
	}
	if (updateFleet) {
		updateFleet.hidden = !hasActiveFilters();
		updateFleet.textContent = `Update whole fleet (${String(fleetUpdates.length)})`;
		updateFleet.disabled = fleetUpdates.length === 0;
	}
	if (copyCommands) {
		copyCommands.disabled = !payload.length || blockedReason !== '';
	}
	const syncInput = (
		input: HTMLInputElement,
		repo: DashboardRepository,
		findings: readonly ReturnType<typeof selectableFindings>[number][],
	): void => {
		const count = findings.filter((finding) => selected.has(selectionKey(repo.name, finding.id, finding.target || null))).length;
		input.checked = findings.length > 0 && count === findings.length;
		input.indeterminate = count > 0 && count < findings.length;
		input.disabled = findings.length === 0;
	};
	forEachRepositoryElement('.update-select', (input) => {
		const htmlInput = input as HTMLInputElement;
		const repo = repoByName(datasetValue(htmlInput, 'repository'));
		const finding = repo ? findingForRepo(repo.name, datasetValue(htmlInput, 'id')) : undefined;
		if (repo && finding) {
			htmlInput.checked = selected.has(selectionKey(repo.name, finding.id, finding.target || null));
			htmlInput.indeterminate = false;
		}
	});
	forEachRepositoryElement('.repo-select', (input) => {
		const htmlInput = input as HTMLInputElement;
		const repo = repoByName(datasetValue(htmlInput, 'repository'));
		if (repo) {
			syncInput(htmlInput, repo, selectableFindings(repo, capabilities));
		}
	});
	forEachRepositoryElement('[data-action="copy-repo-ai"], [data-action="copy-repo-cli"]', (button) => {
		const htmlButton = button as HTMLButtonElement;
		const repoPayload = payload.filter((item) => item.repository === datasetValue(htmlButton, 'repository'));
		htmlButton.disabled =
			!repoPayload.length || (datasetValue(htmlButton, 'action') === 'copy-repo-cli' && dashboardCliBlockReason(repoPayload) !== '');
	});
	if (document.body?.classList) {
		document.body.classList.toggle('has-selection', list.length > 0);
	}
	const hints: string[] = [];
	const warningParts: string[] = [];
	const requiringReview = list.filter((item) => item.status !== 'update').length;
	if (requiringReview > 0) {
		warningParts.push(`${String(requiringReview)} ${requiringReview === 1 ? 'requires review' : 'require review'}`);
		hints.push(
			capabilities.applyUpdates
				? 'Manual-review selections are included in AI prompts but are not applied by Update selected.'
				: 'Manual-review selections are included in AI prompts; CLI commands require update findings.',
		);
	}
	if (blockedReason) {
		warningParts.push('CLI commands unavailable');
		hints.push(blockedReason);
	}
	if (selectionDetails) {
		selectionDetails.hidden = warningParts.length === 0;
		if (warningParts.length === 0) {
			selectionDetails.open = false;
		}
	}
	if (selectionSummary) {
		selectionSummary.textContent = warningParts.join(' · ');
	}
	if (selectionHint) {
		selectionHint.textContent = list.length ? hints.join(' ') : '';
	}
}

function renderMetrics(): void {
	if (!state) {
		return;
	}
	const reports = state.repositories.map((repo) => repo.report).filter((report): report is NonNullable<typeof report> => Boolean(report));
	const findings = reports.flatMap((report) => report.findings);
	const values = {
		repositories: state.repositories.length,
		ready: updateSelections().length,
		updates: findings.filter((finding) => finding.status === 'update').length,
		review: findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length,
		blocked: findings.filter((finding) => finding.status === 'blocked').length,
		errors: reports.filter((report) => report.status === 'error').length,
		gitBlocked: state.repositories.filter((repo) => repo.git && !repo.git.ready).length,
	};
	const setMetric = (selector: string, value: number): void => {
		const element = optionalElement<HTMLElement>(selector);
		if (element) {
			element.textContent = String(value);
		}
	};
	setMetric('#metric-repositories', values.repositories);
	setMetric('#metric-ready', values.ready);
	setMetric('#metric-updates', values.updates);
	setMetric('#metric-review', values.review);
	setMetric('#metric-blocked', values.blocked);
	setMetric('#metric-errors', values.errors);
	setMetric('#metric-git-blocked', values.gitBlocked);
}

function syncMetricFilterStates(): void {
	if (!state || typeof document.querySelectorAll !== 'function') {
		return;
	}
	const query = (searchInput.value || '').trim();
	const status = statusFilter.value;
	const git = gitStatusFilter?.value || 'all';
	for (const button of document.querySelectorAll<HTMLElement>('button[data-metric]')) {
		const metric = datasetValue(button, 'metric');
		let pressed = false;
		if (!query) {
			if (metric === 'all') {
				pressed = status === 'all' && git === 'all';
			} else if (metric === 'git') {
				pressed = status === 'all' && git === 'attention';
			} else if (metric === 'ready' || metric === 'updates' || metric === 'review' || metric === 'blocked' || metric === 'errors') {
				pressed = git === 'all' && status === metric;
			}
		}
		button.setAttribute('aria-pressed', String(pressed));
	}
}

function applyMetricFilter(metric: string): void {
	if (!state) {
		return;
	}
	searchInput.value = '';
	if (metric === 'git') {
		statusFilter.value = 'all';
		gitStatusFilter.value = 'attention';
	} else {
		const allowed = ['ready', 'updates', 'review', 'blocked', 'errors'];
		statusFilter.value = allowed.includes(metric) ? metric : 'all';
		gitStatusFilter.value = 'all';
	}
	handleFiltersChanged();
}

function updateHiddenRepositoryCount(): void {
	hiddenRepositoryCount.textContent = `(${String(inactiveRepositoryCount(state))})`;
}

function syncColumnPickerInputs(): void {
	if (!columnPicker || typeof columnPicker.querySelectorAll !== 'function') {
		return;
	}
	for (const input of columnPicker.querySelectorAll<HTMLInputElement>('input[data-column]')) {
		const column = datasetValue(input, 'column');
		input.checked = !hiddenColumns.has(column);
	}
}

function renderRepositories(): void {
	if (!state) {
		return;
	}
	const visible = applyFilters();
	const scrollY = window.scrollY;
	const hiddenClass = columnKeys
		.filter((key) => hiddenColumns.has(key))
		.map((key) => ` hide-${key}`)
		.join('');
	const body = visible.map((repo) => renderRepositoryRow(repo) + projectRows(repo)).join('');
	replaceContainerHtml(
		repositoriesEl,
		visible.length
			? `<div class="repo-table-scroll"><table class="repo-table${hiddenClass}"><thead>${renderTableHeader(sortKey, sortDirection)}</thead><tbody>${body}</tbody></table></div>`
			: `<p class="muted">${state.repositories.length === 0 ? 'No repositories were found.' : 'No repositories match the current filters.'}</p>`,
	);
	if (repositoryCountEl) {
		repositoryCountEl.textContent = `Showing ${String(visible.length)} of ${String(state.repositories.length)} repositories`;
	}
	if (clearFiltersButton) {
		const active = hasActiveFilters();
		clearFiltersButton.hidden = !active;
		clearFiltersButton.disabled = !active;
	}
	syncMetricFilterStates();
	window.scrollTo(0, scrollY);
}

function setSort(key: string): void {
	if (sortKey === key) {
		sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
	} else {
		sortKey = key;
		sortDirection = 'asc';
	}
	renderRepositories();
	syncSelection();
}

function selectedEligibleUpdates(): readonly UpdateSelection[] {
	const list = selectedList();
	const eligible = new Map(updateSelections().map((item) => [selectionKey(item.repository, item.id, item.target), item]));
	return list
		.map((item) => eligible.get(selectionKey(item.repository, item.id, item.target)))
		.filter((item): item is UpdateSelection => item !== undefined);
}

function closeRefreshMenu(): void {
	if (refreshMenu && refreshToggle && !refreshMenu.hidden) {
		refreshMenu.hidden = true;
		refreshToggle.setAttribute('aria-expanded', 'false');
	}
}

function toggleRefreshMenu(): void {
	if (!refreshMenu || !refreshToggle) {
		return;
	}
	const open = refreshMenu.hidden;
	refreshMenu.hidden = !open;
	refreshToggle.setAttribute('aria-expanded', String(open));
	if (open && refreshAll) {
		refreshAll.focus();
	}
}

function openModal(
	title: string,
	html: string,
	options?: {readonly confirmLabel?: string; readonly danger?: boolean; readonly onConfirm?: ModalAction},
): void {
	const settings = options ?? {};
	modalTitle.textContent = title;
	modalBody.innerHTML = html;
	modalError.textContent = '';
	modalError.hidden = true;
	modalAction = settings.onConfirm ?? null;
	modalConfirm.hidden = !modalAction;
	modalConfirm.textContent = settings.confirmLabel ?? 'Confirm';
	modalConfirm.disabled = false;
	modalConfirm.className = settings.danger ? 'danger' : 'primary';
	modalCancel.textContent = modalAction ? 'Cancel' : 'Close';
	modal.hidden = false;
	const focusTarget = modalBody.querySelector<HTMLElement>('input, textarea, select') ?? modalConfirm;
	if (focusTarget && !focusTarget.hidden) {
		focusTarget.focus();
	}
}

function closeModal(): void {
	modal.hidden = true;
	modalAction = null;
	modalBody.innerHTML = '';
	modalError.textContent = '';
}

async function confirmModal(): Promise<void> {
	if (!modalAction) {
		closeModal();
		return;
	}
	modalConfirm.disabled = true;
	modalError.hidden = true;
	try {
		await modalAction();
		closeModal();
	} catch (error) {
		modalError.textContent = error instanceof Error ? error.message : String(error);
		modalError.hidden = false;
		modalConfirm.disabled = false;
	}
}

function openUpdateConfirmation(
	selections: readonly {readonly repository: string; readonly id: string; readonly target?: string | null; readonly status?: string}[],
): void {
	const valid = selections.filter((item) => item && item.target);
	if (!valid.length) {
		setNotice('No eligible local updates are available for this action.', 'error');
		return;
	}
	const verifications = new Map<string, {repository: string; project: string; branch: string; command: string; warning: string}>();
	const rows = valid
		.map((item) => {
			const repo = repoByName(item.repository);
			const finding = findingForRepo(item.repository, item.id);
			const pkg = finding ? finding.package : item.id;
			const from = finding ? finding.current || finding.declared : '?';
			const replacement = finding ? finding.replacement || item.target : item.target;
			if (repo && finding) {
				const key = `${repo.name}|${finding.project}`;
				if (!verifications.has(key)) {
					const project = repo.report?.projects.find((entry) => entry.path === finding.project);
					verifications.set(key, {
						repository: repo.name,
						project: finding.project,
						branch: repo.git?.branch ?? repo.report?.defaultBranch ?? '',
						command: project?.verify?.length ? project.verify.join(' ') : 'Not configured',
						warning: project?.verifyWarning ?? '',
					});
				}
			}
			return `<li><strong>${escapeAttr(repo ? repo.name : item.repository)}</strong> · ${escapeAttr(pkg)}: <code>${escapeAttr(from)}</code> → <code>${escapeAttr(item.target ?? '')}</code>${replacement && replacement !== item.target ? ` <span class="muted">(declaration ${escapeAttr(replacement)})</span>` : ''}</li>`;
		})
		.join('');
	const verificationRows = [...verifications.values()]
		.map(
			(entry) =>
				`<li><strong>${escapeAttr(entry.repository)}</strong>${entry.project !== '.' ? ` · ${escapeAttr(entry.project)}` : ''}${entry.branch ? ` · branch <code>${escapeAttr(entry.branch)}</code>` : ''}: <code>${escapeAttr(entry.command)}</code>${entry.warning ? ` <span class="muted">(${escapeAttr(entry.warning)})</span>` : ''}</li>`,
		)
		.join('');
	openModal(
		'Confirm dependency updates',
		'<p>Dependency-maintainer will rescan each selected repository, update the selected dependency files in the local working copy, and run the displayed verification. Only verified changes are committed as <code>chore(deps): update dependencies</code> and pushed to each repository’s current branch. A failed update leaves the working copy as it was at the failure for manual recovery; if a push fails after a verified commit, that commit remains local for retry.</p><ul class="update-preview">' +
			rows +
			'</ul><p>Verification and push destination:</p><ul class="update-preview">' +
			verificationRows +
			'</ul>',
		{
			confirmLabel: `Update ${String(valid.length)} dependenc${valid.length === 1 ? 'y' : 'ies'}`,
			onConfirm: async () => {
				const result = await api<{readonly job?: DashboardJob}>('/api/update', {
					method: 'POST',
					body: {selection: valid.map((item) => ({repository: item.repository, id: item.id, target: item.target}))},
				});
				acceptQueuedJob(result);
				setNotice('Update queued. Progress appears in the active operations banner.', 'ok');
			},
		},
	);
}

function exclusionInputPaths(): readonly string[] {
	const paths: string[] = [];
	for (const input of document.querySelectorAll<HTMLInputElement>('input[data-exclusion-suggestion]:checked')) {
		paths.push(input.value);
	}
	const manual = optionalElement<HTMLTextAreaElement>('#exclude-paths');
	if (manual && manual.value) {
		for (const line of String(manual.value).split('\n')) {
			const value = line.trim();
			if (value) {
				paths.push(value);
			}
		}
	}
	return [...new Set(paths)];
}

function renderExclusionPreview(preview: ExcludePreview | null): void {
	const target = optionalElement<HTMLElement>('#exclude-preview');
	if (!target || !preview) {
		return;
	}
	const removed = preview.removedProjects.length
		? preview.removedProjects.map((path) => `<code>${escapeAttr(path)}</code>`).join(' ')
		: 'None';
	const remaining = preview.remainingProblems.length
		? `<ul>${preview.remainingProblems.map((problem) => `<li><code>${escapeAttr(problem.project)}</code>: ${escapeAttr(problem.message)}</li>`).join('')}</ul>`
		: 'None';
	target.innerHTML =
		`<strong>Projected impact</strong><dl>` +
		`<dt>Managed projects</dt><dd>${String(preview.current.projects)} → ${String(preview.projected.projects)}</dd>` +
		`<dt>Blocking problems</dt><dd>${String(preview.current.problems)} → ${String(preview.projected.problems)}</dd>` +
		`<dt>Projects outside discovery</dt><dd>${removed}</dd>` +
		`<dt>Remaining problems</dt><dd>${remaining}</dd>` +
		'</dl>';
	target.hidden = false;
}

async function previewExclusions(repoName: string): Promise<void> {
	const paths = exclusionInputPaths();
	if (!paths.length) {
		setNotice('Select or enter at least one exclusion path.', 'error');
		return;
	}
	const target = optionalElement<HTMLElement>('#exclude-preview');
	if (target) {
		target.hidden = false;
		target.innerHTML = '<p class="muted">Calculating discovery impact…</p>';
	}
	try {
		const preview = await api<ExcludePreview>('/api/exclude/preview', {method: 'POST', body: {repository: repoName, paths}});
		renderExclusionPreview(preview);
	} catch (error) {
		if (target) {
			target.innerHTML = `<p class="modal-error">${escapeAttr(error instanceof Error ? error.message : String(error))}</p>`;
		}
	}
}

function openManageExclusions(repoName: string, defaultPath: string): void {
	const repo = repoByName(repoName);
	if (!repo) {
		return;
	}
	const rules = repo.excludeRules || [];
	const rulesHtml = rules.length
		? rules
				.map(
					(rule) =>
						`<div class="exclusion-rule-row"><code>${escapeAttr(rule)}</code>` +
						`<button type="button" data-action="edit-exclude" data-repository="${escapeAttr(repoName)}" data-path="${escapeAttr(rule)}">Edit</button>` +
						`<button type="button" data-action="remove-exclude" data-repository="${escapeAttr(repoName)}" data-path="${escapeAttr(rule)}">Restore</button></div>`,
				)
				.join('')
		: '<p class="muted">No repository-specific exclusions are configured.</p>';
	const suggestions = repo.report ? suggestedExclusions(repo.report) : [];
	const suggestionHtml = suggestions.length
		? `<div class="exclusion-list">${suggestions
				.map((suggestion) => {
					const already = rules.some((rule) => suggestion.path === rule || suggestion.path.startsWith(`${rule}/`));
					return (
						`<label class="exclusion-option"><input type="checkbox" data-exclusion-suggestion value="${escapeAttr(suggestion.path)}"${already ? ' checked disabled' : ''}>` +
						`<span><code>${escapeAttr(suggestion.path)}</code> · ${String(suggestion.count)} problem${suggestion.count === 1 ? '' : 's'}` +
						`<small>${escapeAttr(suggestion.reasons.join(' · '))}</small></span></label>`
					);
				})
				.join('')}</div>`
		: '<p class="muted">No suggested exclusions. This diagnostic cannot be resolved by excluding a directory.</p>';
	const initial = String(defaultPath || '')
		.replace(/^\.\/+/u, '')
		.replace(/\/+$/u, '');
	const html =
		`<p>Excluded directories are skipped only during dependency discovery in <strong>${escapeAttr(repoName)}</strong>. They remain in the checkout and are still available during verification and staging.</p>` +
		`<h4>Configured repository exclusions</h4>${rulesHtml}` +
		`<h4>Suggested exclusions</h4>${suggestionHtml}` +
		'<label for="exclude-paths">Additional relative directory paths (one per line)</label>' +
		`<textarea id="exclude-paths" autocomplete="off">${escapeAttr(initial)}</textarea>` +
		'<p class="muted">Paths are relative to the repository root. Glob characters are not accepted here.</p>' +
		`<div class="repo-actions"><button type="button" data-action="preview-exclusions" data-repository="${escapeAttr(repoName)}">Preview impact</button></div>` +
		'<div id="exclude-preview" class="exclusion-preview" hidden></div>';
	openModal('Manage discovery exclusions', html, {
		confirmLabel: 'Save and refresh',
		onConfirm: async () => {
			const paths = exclusionInputPaths();
			if (!paths.length) {
				throw new Error('Select or enter at least one exclusion path.');
			}
			const result = await api<{readonly job?: DashboardJob}>('/api/exclude', {method: 'POST', body: {repository: repoName, paths}});
			acceptQueuedJob(result);
			setNotice(`${String(paths.length)} exclusion${paths.length === 1 ? '' : 's'} saved. Refreshing ${repoName}.`, 'ok');
		},
	});
}

function openExclude(repoName: string, defaultPath: string): void {
	openManageExclusions(repoName, defaultPath);
}

function openEditExclude(repoName: string, previousPath: string): void {
	const html =
		`<p>Change the repository-specific exclusion <code>${escapeAttr(previousPath)}</code>.</p>` +
		'<label for="exclude-path">Relative directory path inside the repository</label>' +
		`<input type="text" id="exclude-path" value="${escapeAttr(previousPath)}" autocomplete="off">`;
	openModal('Edit discovery exclusion', html, {
		confirmLabel: 'Save and refresh',
		onConfirm: async () => {
			const input = optionalElement<HTMLInputElement>('#exclude-path');
			const value = input?.value.trim() ?? '';
			const result = await api<{readonly job?: DashboardJob}>('/api/exclude', {
				method: 'PUT',
				body: {repository: repoName, previousPath, path: value},
			});
			acceptQueuedJob(result);
			setNotice(`Exclusion updated. Refreshing ${repoName}.`, 'ok');
		},
	});
}

function confirmRemoveExclude(repoName: string, path: string): void {
	openModal(
		'Restore excluded directory',
		`<p>Remove the exclusion <code>${escapeAttr(path)}</code> and rediscover projects under it in <strong>${escapeAttr(repoName)}</strong>?</p>`,
		{
			confirmLabel: 'Restore and refresh',
			danger: true,
			onConfirm: async () => {
				const result = await api<{readonly job?: DashboardJob}>('/api/exclude', {method: 'DELETE', body: {repository: repoName, path}});
				acceptQueuedJob(result);
				setNotice(`Exclusion removed. Refreshing ${repoName}.`, 'ok');
			},
		},
	);
}

async function showChanges(repoName: string): Promise<void> {
	openModal(`Uncommitted changes in ${repoName}`, '<p class="muted">Loading…</p>', {});
	try {
		const result = await api<{readonly files: readonly string[]; readonly diff: string}>(
			`/api/repositories/${encodeURIComponent(repoName)}/changes`,
		);
		if (modal.hidden) {
			return;
		}
		const files = result.files.length
			? `<p class="muted">Changed project files: ${result.files.map((file) => `<code>${escapeAttr(file)}</code>`).join(' ')}</p>`
			: '';
		modalBody.innerHTML = result.diff.trim()
			? files + `<pre>${escapeAttr(result.diff)}</pre>`
			: '<p class="muted">No uncommitted manifest or lockfile changes compared with HEAD.</p>';
	} catch (error) {
		modalBody.innerHTML = `<p class="modal-error">${escapeAttr(error instanceof Error ? error.message : String(error))}</p>`;
	}
}

async function copyText(text: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(text);
		setNotice('Copied to clipboard.', 'ok');
	} catch {
		const fallback = document.createElement('textarea');
		fallback.value = text;
		fallback.setAttribute('readonly', '');
		fallback.style.position = 'fixed';
		fallback.style.opacity = '0';
		document.body.append(fallback);
		fallback.select();
		let copied = false;
		try {
			copied = document.execCommand('copy');
		} catch {
			copied = false;
		}
		fallback.remove();
		setNotice(copied ? 'Copied to clipboard.' : 'Could not copy to the clipboard.', copied ? 'ok' : 'error');
	}
}

async function refreshRepository(name: string | undefined, mode?: string): Promise<void> {
	setNotice('', '');
	try {
		const body = name ? {repository: name} : {mode: mode || 'changed'};
		const result = await api<{readonly job?: DashboardJob}>('/api/refresh', {method: 'POST', body});
		acceptQueuedJob(result);
		const message = name
			? `Refresh queued for ${name}.`
			: body.mode === 'all'
				? 'Full refresh queued: reloading repositories and rescanning all repositories.'
				: 'Changed-repository check queued.';
		setNotice(message, 'ok');
	} catch (error) {
		setNotice(error instanceof Error ? error.message : String(error), 'error');
	}
}

async function cancelJob(id: string): Promise<void> {
	try {
		const result = await api<{readonly job?: DashboardJob}>(`/api/jobs/${encodeURIComponent(id)}/cancel`, {method: 'POST', body: {}});
		acceptQueuedJob(result);
	} catch (error) {
		setNotice(error instanceof Error ? error.message : String(error), 'error');
	}
}

async function retryJob(id: string): Promise<void> {
	try {
		const result = await api<{readonly job?: DashboardJob}>(`/api/jobs/${encodeURIComponent(id)}/retry`, {method: 'POST', body: {}});
		acceptQueuedJob(result);
		setNotice('Operation queued again.', 'ok');
	} catch (error) {
		setNotice(error instanceof Error ? error.message : String(error), 'error');
	}
}

function handleRepositoryChange(event: Event): void {
	const target = event.target;
	if (!(target instanceof HTMLInputElement) || !state) {
		return;
	}
	if (target.classList.contains('update-select')) {
		const repo = repoByName(datasetValue(target, 'repository'));
		const finding = findingForRepo(datasetValue(target, 'repository'), datasetValue(target, 'id'));
		if (!repo || !finding || !gitReady(repo)) {
			return;
		}
		if (!isSelectableStatus(finding)) {
			return;
		}
		setFindingsSelection(repo, [finding], target.checked);
		syncSelection();
	} else if (target.classList.contains('repo-select')) {
		const repo = repoByName(datasetValue(target, 'repository'));
		if (repo && gitReady(repo)) {
			setFindingsSelection(repo, selectableFindings(repo, capabilities), target.checked);
			syncSelection();
		}
	} else if (target.classList.contains('show-linked-toggle')) {
		showLinked = target.checked;
		if (drawerRepositoryName !== null) {
			const repo = repoByName(drawerRepositoryName);
			if (repo) {
				renderRepositoryDetails(repo);
				const toggle = drawerBody.querySelector<HTMLElement>('.show-linked-toggle');
				toggle?.focus();
			}
		}
	}
}

function handleRepositoryClick(event: Event): void {
	const element = event.target instanceof Element ? event.target : null;
	if (!element || !state) {
		return;
	}
	const target = element.closest<HTMLElement>('button[data-action]');
	if (!target) {
		const row = element.closest<HTMLElement>('tr.repository-row, tr.project-row');
		if (row && !element.closest('input, label, a, select')) {
			openRepositoryDetails(datasetValue(row, 'repository'), element);
		}
		return;
	}
	const action = datasetValue(target, 'action');
	const repoName = datasetValue(target, 'repository');
	if (action === 'sort' && datasetValue(target, 'sort')) {
		setSort(datasetValue(target, 'sort'));
		return;
	}
	if ((action === 'cancel-job' || action === 'retry-job') && datasetValue(target, 'job')) {
		if (action === 'cancel-job') {
			void cancelJob(datasetValue(target, 'job'));
		} else {
			void retryJob(datasetValue(target, 'job'));
		}
		return;
	}
	if (action === 'details' && repoName) {
		openRepositoryDetails(repoName, target);
	} else if (action === 'toggle-projects' && repoName) {
		const repo = repoByName(repoName);
		if (repo) {
			projectExpansion.set(repoName, !projectsExpanded(repo, searchInput.value || '', projectExpansion));
			renderRepositories();
			for (const toggle of repositoriesEl.querySelectorAll<HTMLElement>('.project-toggle')) {
				if (datasetValue(toggle, 'repository') === repoName) {
					toggle.focus();
					break;
				}
			}
		}
	} else if (action === 'refresh' && repoName) {
		void refreshRepository(repoName);
	} else if (action === 'update-repo' && repoName) {
		openUpdateConfirmation(updateSelections(repoByName(repoName)));
	} else if (action === 'exclude' && repoName && datasetValue(target, 'path')) {
		openExclude(repoName, datasetValue(target, 'path'));
	} else if (action === 'manage-exclusions' && repoName) {
		openManageExclusions(repoName, '');
	} else if (action === 'edit-exclude' && repoName && datasetValue(target, 'path')) {
		openEditExclude(repoName, datasetValue(target, 'path'));
	} else if (action === 'remove-exclude' && repoName && datasetValue(target, 'path')) {
		confirmRemoveExclude(repoName, datasetValue(target, 'path'));
	} else if (action === 'preview-exclusions' && repoName) {
		void previewExclusions(repoName);
	} else if (action === 'update-one' && repoName && datasetValue(target, 'id') && datasetValue(target, 'target')) {
		openUpdateConfirmation([
			{repository: repoName, id: datasetValue(target, 'id'), target: datasetValue(target, 'target'), status: 'update'},
		]);
	} else if (action === 'changes' && repoName) {
		void showChanges(repoName);
	} else if (action === 'copy-path' && datasetValue(target, 'path')) {
		void copyText(datasetValue(target, 'path'));
	} else if (action === 'copy-logs' && datasetValue(target, 'job') && repoName) {
		const job = state.jobs.find((candidate) => candidate.id === datasetValue(target, 'job'));
		const logs = job ? repositoryOperationLogs(job, repoName) : [];
		if (logs.length > 0) {
			void copyText(logs.join('\n'));
		}
	} else if ((action === 'copy-repo-ai' || action === 'copy-repo-cli') && repoName) {
		const repoPayload = selectedPayloadsForCurrentState().filter((item) => item.repository === repoName);
		if (action === 'copy-repo-ai') {
			void copyText(dashboardPrompt(repoPayload));
		} else {
			const command = dashboardCommands(repoPayload);
			if (command) {
				void copyText(command);
			}
		}
	}
}

function render(): void {
	if (!state) {
		return;
	}
	const active = currentActiveJobs();
	const lastFinished = state.jobs
		.map((job) => job.finishedAt)
		.filter((value): value is string => Boolean(value))
		.sort()
		.at(-1);
	const pageMeta = optionalElement<HTMLElement>('#page-meta');
	if (pageMeta) {
		pageMeta.textContent = capabilities.observeJobs
			? `${state.owner} · ${state.root}${active.length ? ' · scanning in progress' : ' · all scans complete'}${lastFinished ? ` · last operation ${formatTime(lastFinished)}` : ''}`
			: `${state.owner}${state.root && state.root !== state.owner ? ` · ${state.root}` : ''} · generated ${formatTime(state.generatedAt)}`;
	}
	renderMetrics();
	updateHiddenRepositoryCount();
	renderOperationProgress();
	if (capabilities.refreshRepositories) {
		const refreshBusy = state.jobs.some(
			(job) => (job.status === 'queued' || job.status === 'running') && job.kind === 'refresh' && job.repositoryNames.length > 1,
		);
		if (refreshChanged) {
			refreshChanged.disabled = refreshBusy;
		}
		if (refreshToggle) {
			refreshToggle.disabled = refreshBusy;
		}
		if (refreshAll) {
			refreshAll.disabled = refreshBusy;
		}
		if (refreshBusy) {
			closeRefreshMenu();
		}
	}
	renderRepositories();
	if (drawerRepositoryName !== null) {
		const repo = repoByName(drawerRepositoryName);
		if (repo) {
			renderRepositoryDetails(repo);
		} else {
			closeRepositoryDetails();
		}
	}
	syncSelection();
}

function applyState(next: DashboardState): void {
	state = next;
	pruneSelection();
	render();
}

function connect(): void {
	const source = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
	source.addEventListener('open', () => {
		connectionEl.textContent = 'Live connection active';
		connectionEl.className = 'connection';
	});
	source.addEventListener('snapshot', (event: Event) => {
		if (!(event instanceof MessageEvent) || typeof event.data !== 'string') {
			return;
		}
		try {
			const parsed: unknown = JSON.parse(event.data);
			applyState(parsed as DashboardState);
		} catch (error) {
			setNotice(`Could not read dashboard update: ${String(error)}`, 'error');
		}
	});
	source.onerror = () => {
		connectionEl.textContent = 'Connection interrupted; reconnecting…';
		connectionEl.className = 'connection offline';
	};
}

async function start(): Promise<void> {
	if (embedded) {
		applyState(embedded.state);
		return;
	}
	try {
		applyState(await api<DashboardState>('/api/state'));
		connect();
	} catch (error) {
		connectionEl.textContent = 'Dashboard unavailable';
		connectionEl.className = 'connection offline';
		setNotice(error instanceof Error ? error.message : String(error), 'error');
	}
}

if (refreshChanged) {
	refreshChanged.addEventListener('click', () => {
		closeRefreshMenu();
		void refreshRepository(undefined, 'changed');
	});
}
if (refreshToggle) {
	refreshToggle.addEventListener('click', (event) => {
		event.stopPropagation();
		toggleRefreshMenu();
	});
}
if (refreshAll) {
	refreshAll.addEventListener('click', () => {
		closeRefreshMenu();
		refreshToggle?.focus();
		void refreshRepository(undefined, 'all');
	});
}
document.addEventListener('click', (event) => {
	if (refreshMenu && refreshSplit && !refreshMenu.hidden && !(event.target instanceof Node && refreshSplit.contains(event.target))) {
		closeRefreshMenu();
	}
});
if (updateAll) {
	updateAll.addEventListener('click', () => {
		openUpdateConfirmation(visibleUpdateSelections());
	});
}
if (updateFleet) {
	updateFleet.addEventListener('click', () => {
		openUpdateConfirmation(updateSelections());
	});
}
if (updateSelected) {
	updateSelected.addEventListener('click', () => {
		openUpdateConfirmation(selectedEligibleUpdates());
	});
}
copyPrompt?.addEventListener('click', () => {
	const payload = selectedPayloadsForCurrentState();
	if (payload.length) {
		void copyText(dashboardPrompt(payload));
	}
});
copyCommands?.addEventListener('click', () => {
	const command = dashboardCommands(selectedPayloadsForCurrentState());
	if (command) {
		void copyText(command);
	}
});
selectCompatible?.addEventListener('click', () => {
	selectCompatibleInView();
	syncSelection();
});
selectAll?.addEventListener('change', () => {
	setVisibleFindingsSelection(Boolean(selectAll.checked));
	syncSelection();
});
selectFleet?.addEventListener('click', () => {
	selectWholeFleet();
	syncSelection();
});
searchInput.addEventListener('input', handleFiltersChanged);
showInactiveInput.addEventListener('change', () => {
	showInactive = showInactiveInput.checked;
	persistShowInactivePreference(showInactive);
	handleFiltersChanged();
});

function persistShowInactivePreference(value: boolean): void {
	persistBooleanPreference(showInactivePreferenceKey, value);
}
statusFilter.addEventListener('change', handleFiltersChanged);
gitStatusFilter.addEventListener('change', handleFiltersChanged);
overviewEl.addEventListener('click', (event) => {
	const target = event.target instanceof Element ? event.target.closest<HTMLElement>('button[data-metric]') : null;
	if (target && datasetValue(target, 'metric')) {
		applyMetricFilter(datasetValue(target, 'metric'));
	}
});
clearFiltersButton?.addEventListener('click', () => {
	searchInput.value = '';
	statusFilter.value = 'all';
	gitStatusFilter.value = 'all';
	handleFiltersChanged();
	searchInput.focus();
});
columnPicker?.addEventListener('change', (event) => {
	const target = event.target;
	if (!(target instanceof HTMLInputElement)) {
		return;
	}
	const column = datasetValue(target, 'column');
	if (!column) {
		return;
	}
	if (target.checked) {
		hiddenColumns.delete(column);
	} else {
		hiddenColumns.add(column);
	}
	persistHiddenColumnsPreference(columnPreferenceKey, hiddenColumns);
	renderRepositories();
	syncSelection();
});
modalCancel.addEventListener('click', closeModal);
modalConfirm.addEventListener('click', () => {
	void confirmModal();
});
modal.addEventListener('click', (event) => {
	if (event.target === modal) {
		closeModal();
	}
});
document.addEventListener('keydown', (event) => {
	if (event.key !== 'Escape') {
		return;
	}
	if (refreshMenu && refreshToggle && !refreshMenu.hidden) {
		closeRefreshMenu();
		refreshToggle.focus();
	} else if (!modal.hidden) {
		closeModal();
	} else if (!drawer.hidden) {
		closeRepositoryDetails();
	}
});
drawerClose.addEventListener('click', closeRepositoryDetails);
drawerBackdrop.addEventListener('click', closeRepositoryDetails);
repositoriesEl.addEventListener('change', handleRepositoryChange);
drawerBody.addEventListener('change', handleRepositoryChange);
repositoriesEl.addEventListener('click', handleRepositoryClick);
drawerBody.addEventListener('click', handleRepositoryClick);
modalBody.addEventListener('click', handleRepositoryClick);
operationProgressEl.addEventListener('click', (event) => {
	const target = event.target instanceof Element ? event.target.closest<HTMLElement>('button[data-action="cancel-job"]') : null;
	if (target && datasetValue(target, 'job')) {
		void cancelJob(datasetValue(target, 'job'));
	}
});
setInterval(() => {
	const now = Date.now();
	for (const element of document.querySelectorAll<HTMLElement>('.elapsed[data-started]')) {
		element.textContent = formatElapsed(now - Number(datasetValue(element, 'started')));
	}
	for (const element of document.querySelectorAll<HTMLElement>('.eta[data-started]')) {
		const elapsed = now - Number(datasetValue(element, 'started'));
		element.textContent = formatEta(elapsed, Number(datasetValue(element, 'completed')), Number(datasetValue(element, 'total')));
	}
}, 1000);

void start();
