import {
	dashboardCliBlockReason,
	dashboardCommands,
	dashboardPrompt,
	escapeHtml,
	findingDetailRows,
	findingLabels,
	findingLine,
	isSelectableFinding,
	jobStatusLabels,
	projectLockfile,
	sectionLabels,
	selectionPayload,
	shellQuote,
	statusLabels,
	verificationLines,
	versionSummaryParts,
} from './dashboardModel.js';

/** Returns the shared browser runtime embedded in the live console and static reports. */
export function dashboardClientScript(): string {
	return `<script>
(() => {
	const tokenMeta = document.querySelector('meta[name="dashboard-token"]');
	const token = tokenMeta ? tokenMeta.content : '';
	const embeddedElement = document.querySelector('#dashboard-data');
	const embedded = embeddedElement && embeddedElement.textContent && embeddedElement.textContent.trim() ? JSON.parse(embeddedElement.textContent) : null;
	const capabilities = embedded ? embedded.capabilities : {"observeJobs":true,"refreshRepositories":true,"applyUpdates":true,"inspectChanges":true,"manageExclusions":true,"copyPromptAndCommands":true,"selectFindings":true,"filterRepositories":true};
	const dashboardPrompt = ${dashboardPrompt.toString()};
	const dashboardCommands = ${dashboardCommands.toString()};
	const dashboardCliBlockReason = ${dashboardCliBlockReason.toString()};
	const statusLabels = ${JSON.stringify(statusLabels)};
	const findingLabels = ${JSON.stringify(findingLabels)};
	const sectionLabels = ${JSON.stringify(sectionLabels)};
	const jobStatusLabels = ${JSON.stringify(jobStatusLabels)};
	const escapeHtml = ${escapeHtml.toString()};
	const shellQuote = ${shellQuote.toString()};
	const projectLockfile = ${projectLockfile.toString()};
	const verificationLines = ${verificationLines.toString()};
	const selectionPayload = ${selectionPayload.toString()};
	const findingLine = ${findingLine.toString()};
	const isSelectableFinding = ${isSelectableFinding.toString()};
	const versionSummaryParts = ${versionSummaryParts.toString()};
	const findingDetailRows = ${findingDetailRows.toString()};
	const repositoriesEl = document.querySelector('#repositories');
	const noticeEl = document.querySelector('#notice');
	const connectionEl = document.querySelector('#connection');
	const operationProgressEl = document.querySelector('#operation-progress') || {hidden: true, innerHTML: '', addEventListener() {}};
	const showInactiveInput = document.querySelector('#show-inactive') || {checked: true, addEventListener() {}};
	const hiddenRepositoryCount = document.querySelector('#hidden-repository-count') || {textContent: ''};
	const showInactivePreferenceKey = 'dependency-maintainer.showInactiveRepositories';
	const drawer = document.querySelector('#repository-drawer');
	const drawerTitle = document.querySelector('#drawer-title');
	const drawerBody = document.querySelector('#drawer-body');
	const drawerClose = document.querySelector('#drawer-close');
	const drawerBackdrop = document.querySelector('#drawer-backdrop');
	const modal = document.querySelector('#modal');
	const modalTitle = document.querySelector('#modal-title');
	const modalBody = document.querySelector('#modal-body');
	const modalError = document.querySelector('#modal-error');
	const modalConfirm = document.querySelector('#modal-confirm');
	const modalCancel = document.querySelector('#modal-cancel');
	const searchInput = document.querySelector('#repo-search') || {value: '', addEventListener() {}, focus() {}};
	const statusFilter = document.querySelector('#repo-status') || {value: 'all', addEventListener() {}};
	const gitStatusFilter = document.querySelector('#repo-git-status') || {value: 'all', addEventListener() {}};
	const selectAll = document.querySelector('#select-all-updates');
	const selectAllLabel = document.querySelector('#select-all-label');
	const selectFleet = document.querySelector('#select-whole-fleet');
	const selectCompatible = document.querySelector('#select-cli-compatible');
	const selectionCount = document.querySelector('#selection-count');
	const selectionDetails = document.querySelector('#selection-details');
	const selectionSummary = document.querySelector('#selection-summary');
	const selectionHint = document.querySelector('#selection-hint');
	const updateSelected = document.querySelector('#update-selected');
	const updateAll = document.querySelector('#update-all');
	const updateFleet = document.querySelector('#update-whole-fleet');
	const toolbarEl = document.querySelector('.toolbar');
	const overviewEl = document.querySelector('.overview');
	const repositoryCountEl = document.querySelector('#repository-result-count');
	const clearFiltersButton = document.querySelector('#clear-filters');
	const columnPicker = document.querySelector('#column-picker');
	const refreshSplit = document.querySelector('.refresh-split');
	const refreshChanged = document.querySelector('#refresh-changed');
	const refreshToggle = document.querySelector('#refresh-toggle');
	const refreshMenu = document.querySelector('#refresh-menu');
	const refreshAll = document.querySelector('#refresh-all');
	const copyPrompt = document.querySelector('#copy-ai-prompt');
	const copyCommands = document.querySelector('#copy-cli-commands');
	let state = null;
	let selected = new Map();
	const projectExpansion = new Map();
	let showLinked = false;
	let showInactive = capabilities.filterRepositories ? readShowInactivePreference() : true;
	showInactiveInput.checked = showInactive;
	const columnKeys = ['release', 'branch', 'git', 'ci', 'workingCopy'];
	const columnPreferenceKey = 'dependency-maintainer.hiddenColumns';
	let hiddenColumns = readHiddenColumnsPreference();
	let sortKey = 'name';
	let sortDirection = 'asc';
	syncColumnPickerInputs();
	let drawerRepositoryName = null;
	let drawerReturnFocus = null;
	let modalAction = null;

	function forEachRepositoryElement(selector, callback) {
		for (const element of repositoriesEl.querySelectorAll(selector)) {
			callback(element);
		}
		if (drawerRepositoryName !== null) {
			for (const element of drawerBody.querySelectorAll(selector)) {
				callback(element);
			}
		}
	}

	function esc(value) {
		return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
	}

	function captureOpenDetails(container) {
		const open = new Set();
		if (!container || typeof container.querySelectorAll !== 'function') {
			return open;
		}
		for (const item of container.querySelectorAll('details[data-detail-key]')) {
			if (item.open && item.dataset && item.dataset.detailKey) {
				open.add(item.dataset.detailKey);
			}
		}
		return open;
	}

	function restoreOpenDetails(container, open) {
		if (!container || !open || open.size === 0 || typeof container.querySelectorAll !== 'function') {
			return;
		}
		for (const item of container.querySelectorAll('details[data-detail-key]')) {
			if (item.dataset && open.has(item.dataset.detailKey)) {
				item.open = true;
			}
		}
	}

	function focusSnapshot(element) {
		const data = element.dataset || {};
		return {
			tag: String(element.tagName || ''),
			id: element.id || '',
			className: typeof element.className === 'string' ? element.className : '',
			action: data.action || '',
			repository: data.repository || '',
			findingId: data.id || '',
			target: data.target || '',
			job: data.job || '',
			path: data.path || '',
			sort: data.sort || '',
			detailKey: data.detailKey || '',
			type: typeof element.type === 'string' ? element.type : '',
		};
	}

	function captureFocus(container) {
		if (!container || typeof container.contains !== 'function') {
			return null;
		}
		const active = document.activeElement;
		if (!active || !container.contains(active)) {
			return null;
		}
		return focusSnapshot(active);
	}

	function restoreFocus(container, snapshot) {
		if (!snapshot || !container || typeof container.querySelectorAll !== 'function') {
			return;
		}
		const candidates = [...container.querySelectorAll(snapshot.tag)];
		const target = candidates.find((candidate) => {
			if (String(candidate.tagName || '') !== snapshot.tag) {
				return false;
			}
			if (snapshot.id && candidate.id !== snapshot.id) {
				return false;
			}
			if (snapshot.className && candidate.className !== snapshot.className) {
				return false;
			}
			const data = candidate.dataset || {};
			return (data.action || '') === snapshot.action
				&& (data.repository || '') === snapshot.repository
				&& (data.id || '') === snapshot.findingId
				&& (data.target || '') === snapshot.target
				&& (data.job || '') === snapshot.job
				&& (data.path || '') === snapshot.path
				&& (data.sort || '') === snapshot.sort
				&& (data.detailKey || '') === snapshot.detailKey
				&& (typeof candidate.type === 'string' ? candidate.type : '') === snapshot.type;
		});
		if (target && typeof target.focus === 'function') {
			try {
				target.focus({preventScroll: true});
			} catch {
				target.focus();
			}
		}
	}

	function replaceContainerHtml(container, html) {
		if (!container || container.innerHTML === html) {
			return;
		}
		const openDetails = captureOpenDetails(container);
		const focus = captureFocus(container);
		const scrollTop = container.scrollTop || 0;
		container.innerHTML = html;
		restoreOpenDetails(container, openDetails);
		if (scrollTop) {
			container.scrollTop = scrollTop;
		}
		restoreFocus(container, focus);
	}

	function readShowInactivePreference() {
		try {
			return window.localStorage.getItem(showInactivePreferenceKey) === 'true';
		} catch {
			return false;
		}
	}

	function persistShowInactivePreference(value) {
		try {
			window.localStorage.setItem(showInactivePreferenceKey, value ? 'true' : 'false');
		} catch {
			// Storage can be unavailable in private or restricted contexts.
		}
	}

	function readHiddenColumnsPreference() {
		try {
			const raw = window.localStorage.getItem(columnPreferenceKey);
			if (!raw) {
				return new Set();
			}
			const parsed = JSON.parse(raw);
			return new Set(Array.isArray(parsed) ? parsed.filter((key) => columnKeys.includes(key)) : []);
		} catch {
			return new Set();
		}
	}

	function persistHiddenColumnsPreference() {
		try {
			window.localStorage.setItem(columnPreferenceKey, JSON.stringify([...hiddenColumns]));
		} catch {
			// Storage can be unavailable in private or restricted contexts.
		}
	}

	function syncColumnPickerInputs() {
		if (!columnPicker || typeof columnPicker.querySelectorAll !== 'function') {
			return;
		}
		for (const input of columnPicker.querySelectorAll('input[data-column]')) {
			input.checked = !hiddenColumns.has(input.dataset.column);
		}
	}

	function inactiveRepositoryCount() {
		if (!state) {
			return 0;
		}
		return state.repositories.filter((repo) => {
			const status = repo.report ? repo.report.status : 'pending';
			return status === 'skipped' || status === 'unsupported';
		}).length;
	}

	function updateHiddenRepositoryCount() {
		hiddenRepositoryCount.textContent = '(' + inactiveRepositoryCount() + ')';
	}

	function repositoryHasProjectRows(repo) {
		const projects = repo && repo.report ? repo.report.projects : [];
		return projects.length > 0 && !(projects.length === 1 && projects[0].path === '.');
	}

	function projectsExpanded(repo) {
		if (!repositoryHasProjectRows(repo)) {
			return false;
		}
		if (projectExpansion.has(repo.name)) {
			return projectExpansion.get(repo.name);
		}
		return Boolean((searchInput.value || '').trim());
	}

	function problemSeverity(problem) {
		return problem && problem.severity ? problem.severity : 'error';
	}

	function blockingProblems(report) {
		return report && Array.isArray(report.problems) ? report.problems.filter((problem) => problemSeverity(problem) !== 'info') : [];
	}

	function blockingProblemCount(report) {
		return blockingProblems(report).length;
	}

	function suggestedExclusionPath(project) {
		const parts = String(project || '').split('/').filter(Boolean);
		const marker = parts.findIndex((part) => ['fixtures', '__fixtures__', 'testdata', 'examples', 'templates'].includes(part));
		return marker >= 0 ? parts.slice(0, marker + 1).join('/') : parts.join('/');
	}

	function suggestedExclusions(report) {
		const groups = new Map();
		for (const problem of blockingProblems(report)) {
			if (!problem.project || problem.project === '.') {
				continue;
			}
			const path = suggestedExclusionPath(problem.project);
			if (!path) {
				continue;
			}
			const entry = groups.get(path) || {path: path, count: 0, reasons: []};
			entry.count += 1;
			const reason = problem.message || 'Discovery problem';
			if (!entry.reasons.includes(reason)) {
				entry.reasons.push(reason);
			}
			groups.set(path, entry);
		}
		return [...groups.values()].sort((left, right) => right.count - left.count || left.path.localeCompare(right.path));
	}

	function formatTime(value) {
		return value ? value.replace('T', ' ').slice(0, 16) + ' UTC' : 'never';
	}

	function formatFailureMessage(message) {
		const lines = String(message || '').split('\\n');
		const firstLine = lines.shift() || '';
		const detail = lines.join('\\n').trim();
		return esc(firstLine) + (detail ? '<pre>' + esc(detail) + '</pre>' : '');
	}

	function setNotice(text, kind) {
		noticeEl.textContent = text || '';
		noticeEl.className = 'notice' + (kind ? ' ' + kind : '');
	}

	async function api(path, options) {
		const settings = options || {};
		const headers = {'x-dashboard-token': token};
		const init = {method: settings.method || 'GET', headers};
		if (settings.body !== undefined) {
			headers['content-type'] = 'application/json';
			init.body = JSON.stringify(settings.body);
		}
		const response = await fetch(path, init);
		const text = await response.text();
		let data = null;
		try {
			data = text ? JSON.parse(text) : null;
		} catch {
			data = null;
		}
		if (!response.ok) {
			throw new Error(data && data.error ? data.error : 'Request failed (' + response.status + ').');
		}
		return data;
	}

	function repoByName(name) {
		return state ? state.repositories.find((repo) => repo.name === name) : undefined;
	}

	function findingFor(repository, id) {
		const repo = repoByName(repository);
		return repo && repo.report ? repo.report.findings.find((finding) => finding.id === id) : undefined;
	}

	function selectionKey(repository, id, target) {
		return JSON.stringify([repository, id, target || null]);
	}

	function selectableFindings(repo) {
		if (!capabilities.selectFindings || !repo || !repo.report || !gitReady(repo)) {
			return [];
		}
		return repo.report.findings.filter(isSelectableFinding);
	}

	function selectionFor(repo, finding) {
		return {repository: repo.name, id: finding.id, target: finding.target || null, status: finding.status, package: finding.package};
	}

	function setFindingsSelection(repo, findings, checked) {
		for (const finding of findings) {
			const key = selectionKey(repo.name, finding.id, finding.target || null);
			if (checked) {
				selected.set(key, selectionFor(repo, finding));
			} else {
				selected.delete(key);
			}
		}
	}

	function selectedList() {
		return [...selected.values()];
	}

	function hasActiveFilters() {
		return Boolean((searchInput.value || '').trim())
			|| statusFilter.value !== 'all'
			|| (gitStatusFilter && gitStatusFilter.value !== 'all');
	}

	function visibleRepositoryNames() {
		const visible = applyFilters() || [];
		return new Set(visible.map((repo) => repo.name));
	}

	function visibleRepositories() {
		const names = visibleRepositoryNames();
		return state ? state.repositories.filter((repo) => names.has(repo.name)) : [];
	}

	function visibleSelectableEntries() {
		return visibleRepositories().flatMap((repo) =>
			selectableFindings(repo).map((finding) => ({repo, finding})),
		);
	}

	function updateSelections(repo) {
		if (!capabilities.applyUpdates || !state) {
			return [];
		}
		return state.repositories
			.filter((item) => repo === undefined || item.name === repo.name)
			.filter((item) => item.writable && !item.busy && gitReady(item) && item.report && blockingProblemCount(item.report) === 0)
			.flatMap((item) =>
				(item.report ? item.report.findings : [])
					.filter((finding) => finding.status === 'update' && finding.target)
					.map((finding) => ({repository: item.name, id: finding.id, target: finding.target})),
			);
	}

	function visibleUpdateSelections() {
		const names = visibleRepositoryNames();
		return updateSelections().filter((item) => names.has(item.repository));
	}

	function setVisibleFindingsSelection(checked) {
		for (const entry of visibleSelectableEntries()) {
			setFindingsSelection(entry.repo, [entry.finding], checked);
		}
	}

	function selectCompatibleInView() {
		const visible = visibleSelectableEntries();
		for (const entry of visible) {
			setFindingsSelection(entry.repo, [entry.finding], entry.finding.status === 'update');
		}
	}

	function selectWholeFleet() {
		if (!state) {
			return;
		}
		for (const repo of state.repositories) {
			setFindingsSelection(repo, selectableFindings(repo), true);
		}
	}

	function pruneHiddenSelection() {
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

	function handleFiltersChanged() {
		pruneHiddenSelection();
		renderRepositories();
		syncSelection();
	}

	function pruneSelection() {
		if (!state) {
			selected = new Map();
			return;
		}
		for (const [key, item] of selected) {
			const repo = repoByName(item.repository);
			const finding = repo && repo.report ? repo.report.findings.find((candidate) => candidate.id === item.id) : undefined;
			if (!repo || !gitReady(repo) || !finding || finding.status !== item.status || (finding.target || null) !== item.target) {
				selected.delete(key);
			}
		}
	}

	function payloadFor(item) {
		const repo = repoByName(item.repository);
		const finding = repo && repo.report ? repo.report.findings.find((candidate) => candidate.id === item.id) : undefined;
		if (!repo || !finding) {
			return null;
		}
		const project = repo.report.projects.find((entry) => entry.path === finding.project);
		const normalizedRepo = {
			name: repo.name,
			url: repo.url,
			localPath: repo.localPath,
			...(repo.localKind === null || repo.localKind === undefined ? {} : {localKind: repo.localKind}),
			localReady: repo.localReady,
			...(repo.report ? {defaultBranch: repo.report.defaultBranch || ''} : {}),
		};
		return selectionPayload(normalizedRepo, project, finding, findingLine(finding));
	}
	function selectedPayloads() {
		return selectedList().map(payloadFor).filter(Boolean);
	}

	function jobLifecycleRank(job) {
		if (job.status === 'queued') {
			return 0;
		}
		return job.status === 'running' ? 1 : 2;
	}

	function jobSnapshotSupersedes(incoming, current) {
		const rankDifference = jobLifecycleRank(incoming) - jobLifecycleRank(current);
		if (rankDifference !== 0) {
			return rankDifference > 0;
		}
		const incomingCompleted = (incoming.progress && incoming.progress.completed) || 0;
		const currentCompleted = (current.progress && current.progress.completed) || 0;
		if (incomingCompleted !== currentCompleted) {
			return incomingCompleted > currentCompleted;
		}
		const incomingLogs = (incoming.logs && incoming.logs.length) || 0;
		const currentLogs = (current.logs && current.logs.length) || 0;
		return incomingLogs >= currentLogs;
	}

	function acceptQueuedJob(result) {
		if (!state || !result || !result.job) {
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

	function activeJobs() {
		return state ? state.jobs.filter((job) => job.status === 'queued' || job.status === 'running') : [];
	}

	function attentionRepo(repo) {
		const report = repo.report;
		return Boolean(report && (report.status === 'error' || report.status === 'updates' || report.status === 'review' || report.checks === 'failure'));
	}

	function gitReady(repo) {
		return !repo || !repo.git || repo.git.ready;
	}

	function gitBlocker(repo) {
		const git = repo && repo.git;
		if (!git || git.ready || (repo.report && repo.report.status === 'skipped')) {
			return '';
		}
		return [git.reason, git.suggestion].filter(Boolean).join(' ') || git.summary || 'Git working copy is not ready.';
	}

	function gitStatusTitle(git) {
		const parts = [];
		if (git.reason) {
			parts.push(git.reason);
		}
		if (git.suggestion) {
			parts.push(git.suggestion);
		}
		if (parts.length === 0 && git.untracked > 0) {
			parts.push(git.untracked + (git.untracked === 1 ? ' untracked file' : ' untracked files') + '; updates leave untracked files untouched.');
		}
		if (parts.length === 0) {
			parts.push('Working tree is clean and synchronized with ' + (git.upstream || 'the upstream branch') + '.');
		}
		return parts.join(' ');
	}

	function gitStatusCell(repo) {
		const git = repo && repo.git;
		if (!git) {
			return '<span class="muted">—</span>';
		}
		const labels = [];
		if (git.staged > 0) {
			labels.push(git.staged + ' staged');
		}
		if (git.modified > 0) {
			labels.push(git.modified + ' modified');
		}
		if (git.untracked > 0) {
			labels.push(git.untracked + ' untracked');
		}
		if (git.state === 'not-git') {
			labels.push('Not a Git checkout');
		} else if (git.state === 'detached') {
			labels.push('Detached HEAD');
		} else if (git.state === 'no-upstream') {
			labels.push('No upstream');
		} else if (git.state === 'unavailable') {
			if (labels.length === 0) {
				labels.push(git.summary || 'Unavailable');
			}
		} else {
			if (git.ahead > 0) {
				labels.push(git.ahead + ' unpushed');
			}
			if (git.behind > 0) {
				labels.push(git.behind + ' behind');
			}
		}
		if (labels.length === 0) {
			return '<span class="git-status git-status-clean" title="' + esc(gitStatusTitle(git)) + '">Clean</span>';
		}
		const tone = git.ready ? 'warn' : 'blocked';
		return '<span class="git-status git-status-' + tone + '" title="' + esc(gitStatusTitle(git)) + '">' + esc(labels.join(' · ')) + '</span>';
	}

	function attentionCell(review, problems) {
		const parts = [];
		if (review > 0) {
			parts.push('<span class="attention-review" title="' + review + (review === 1 ? ' dependency requires manual review' : ' dependencies require manual review') + '">' + review + ' review</span>');
		}
		if (problems > 0) {
			parts.push('<span class="attention-problem" title="' + problems + (problems === 1 ? ' blocking problem' : ' blocking problems') + '">' + problems + ' problem' + (problems === 1 ? '' : 's') + '</span>');
		}
		return parts.length ? parts.join('<span class="attention-sep"> · </span>') : '<span class="muted">—</span>';
	}

	function releaseCell(repo) {
		const release = repo.report && repo.report.latestRelease;
		if (!release) {
			return '<span class="muted">—</span>';
		}
		const version = '<a href="' + esc(release.url) + '" target="_blank" rel="noreferrer" title="' + esc(release.tag) + '">' + esc(release.tag) + '</a>';
		if (release.commitsSince === null || release.commitsSince === undefined || release.commitsSince === 0) {
			return version;
		}
		const count = '+' + release.commitsSince;
		const label = release.commitsSince + (release.commitsSince === 1 ? ' commit since ' : ' commits since ') + release.tag;
		const commits = release.compareUrl
			? '<a href="' + esc(release.compareUrl) + '" target="_blank" rel="noreferrer" title="' + esc(label) + '">' + count + '</a>'
			: '<span title="' + esc(label) + '">' + count + '</span>';
		return version + '<span class="release-commits">' + commits + '</span>';
	}

	function branchCell(repo) {
		const branch = repo.git && repo.git.branch ? repo.git.branch : repo.report && repo.report.defaultBranch;
		return branch ? esc(branch) : '<span class="muted">—</span>';
	}

	function activityLabel(repo) {
		if (!repo || !repo.busy) {
			return '';
		}
		for (const job of activeJobs()) {
			const active = job.progress.active || [];
			if (active.includes(repo.name)) {
				return job.kind === 'update' ? 'Updating…' : 'Scanning…';
			}
		}
		for (const job of activeJobs()) {
			if (job.status === 'running' && job.kind === 'refresh' && job.progress.active && job.progress.active.length > 0) {
				continue;
			}
			if (job.repositoryNames.includes(repo.name)) {
				return job.kind === 'update' ? 'Queued update' : 'Queued';
			}
		}
		return 'Busy';
	}

	function verificationHtml(project) {
		if (!project || project.status === 'unsupported') {
			return '';
		}
		const command = project.verify && project.verify.length ? project.verify.join(' ') : '';
		const source = project.verifySource === 'verify'
			? 'auto-detected from verify script'
			: project.verifySource === 'ci'
				? 'fallback auto-detected from ci script'
				: project.verifySource === 'configured'
					? 'configured explicitly'
					: '';
		const summary = command
			? 'Verification: <code>' + esc(command) + '</code>' + (source ? ' · ' + esc(source) : '')
			: 'Verification: not configured';
		const warning = project.verifyWarning
			? ' · ' + esc(project.verifyWarning)
			: command
				? ''
				: ' · Add a "verify" script or configure verification to enable automatic updates.';
		return '<div class="verification' + ((project.verifyWarning || !command) ? ' warn' : '') + '">' + summary + warning + '</div>';
	}

	function updateBlockers(repo) {
		const blockers = [];
		const report = repo.report;
		const activity = activityLabel(repo);
		if (activity) {
			blockers.push('Operation in progress: ' + activity);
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
				blockingCount + ' blocking diagnostic' + (blockingCount === 1 ? '' : 's') + '. Resolve the issue or exclude unrelated directories below.',
			);
		}
		const ready = report.findings.filter((finding) => finding.status === 'update').length;
		if (blockers.length === 0 && ready === 0) {
			const review = report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length;
			if (review > 0) {
				blockers.push('No automatic updates are ready: ' + review + ' dependenc' + (review === 1 ? 'y requires' : 'ies require') + ' review.');
			}
		}
		return blockers;
	}

	function problemCause(message) {
		const firstLine = (message || '').split('\\n')[0] || '';
		return firstLine.replace(/^(?:@[a-z\\d][\\w.-]*\\/)?[a-z\\d][\\w.-]*: /i, '') || firstLine;
	}

	function problemPrefix(message) {
		const firstLine = (message || '').split('\\n')[0] || '';
		const match = /^((?:@[a-z\\d][\\w.-]*\\/)?[a-z\\d][\\w.-]*): /i.exec(firstLine);
		return match ? match[1] : '';
	}

	function renderProblems(report, repo) {
		const blocking = blockingProblems(report);
		const informational = (report.problems || []).filter((problem) => problemSeverity(problem) === 'info');
		const renderGroup = (problems, open) => {
			const groups = new Map();
			for (const problem of problems) {
				const cause = problemCause(problem.message);
				const entries = groups.get(cause) || [];
				entries.push(problem);
				groups.set(cause, entries);
			}
			return [...groups].map(([cause, entries], index) => {
				const detailKey = 'problem:' + repo.name + ':' + (open ? 'blocking' : 'info') + ':' + index;
				const items = entries.map((problem) => {
					const prefix = problemPrefix(problem.message);
					const subject = prefix
						? '<code>' + esc(prefix) + '</code> in <code>' + esc(problem.project) + '</code>'
						: '<code>' + esc(problem.project) + '</code>';
					const suggestion = problem.suggestion ? '<p class="diagnostic-suggestion">' + esc(problem.suggestion) + '</p>' : '';
					const exclude = capabilities.manageExclusions && problem.project !== '.'
						? ' <button type="button" data-action="exclude" data-repository="' + esc(repo.name) + '" data-path="' + esc(suggestedExclusionPath(problem.project)) + '">Review exclusion…</button>'
						: '';
					return '<li><div>' + subject + exclude + '</div>' + suggestion + '</li>';
				}).join('');
				return '<details class="problem-group" data-detail-key="' + esc(detailKey) + '"' + (open ? ' open' : '') + '><summary data-detail-key="' + esc(detailKey) + '"><strong>' + esc(cause) + '</strong> · ' + entries.length + ' location' + (entries.length === 1 ? '' : 's') + '</summary><ul>' + items + '</ul></details>';
			}).join('');
		};
		const blockingHtml = blocking.length
			? '<section class="problems"><div class="problem-heading"><h4>Scan incomplete (' + blocking.length + ' blocking diagnostic' + (blocking.length === 1 ? '' : 's') + ')</h4>'
				+ (capabilities.manageExclusions
					? '<button type="button" data-action="manage-exclusions" data-repository="' + esc(repo.name) + '">Manage exclusions</button>'
					: '')
				+ '</div>'
				+ '<p class="muted">Automatic updates are unavailable until these issues are resolved. Review each issue'
				+ (capabilities.manageExclusions ? ', then exclude only unrelated fixture, template, or generated directories.' : '.') + '</p>'
				+ renderGroup(blocking, blocking.length <= 8)
				+ '</section>'
			: '';
		const infoKey = 'discovery:' + repo.name;
		const infoHtml = informational.length
			? '<details class="technical discovery-notes" data-detail-key="' + esc(infoKey) + '"><summary data-detail-key="' + esc(infoKey) + '">Discovery notes (' + informational.length + ')</summary>' + renderGroup(informational, false) + '</details>'
			: '';
		return blockingHtml + infoHtml;
	}

	function renderExcludeRules(repo) {
		const rules = repo.excludeRules || [];
		const globalRules = repo.globalExcludeRules || [];
		const localRules = repo.configuration
			? repo.configuration.excludes.filter((entry) => entry.origin === 'repository').map((entry) => entry.pattern)
			: [];
		const localHtml = localRules.length
			? '<ul>' + localRules.map((rule) => '<li><code>' + esc(rule) + '</code> <span class="scope-badge">Repository config</span></li>').join('') + '</ul>'
			: '';
		if (!capabilities.manageExclusions && rules.length === 0 && globalRules.length === 0 && localRules.length === 0) {
			return '';
		}
		const repoHtml = rules.length
			? '<ul>' + rules.map((rule) => '<li><code>' + esc(rule) + '</code> <span class="scope-badge">Repository</span> '
				+ (capabilities.manageExclusions
					? '<button type="button" data-action="edit-exclude" data-repository="' + esc(repo.name) + '" data-path="' + esc(rule) + '">Edit</button> '
						+ '<button type="button" data-action="remove-exclude" data-repository="' + esc(repo.name) + '" data-path="' + esc(rule) + '">Restore</button>'
					: '')
				+ '</li>').join('') + '</ul>'
			: (capabilities.manageExclusions ? '<p class="muted">No fleet repository-specific exclusions.</p>' : '');
		const globalHtml = globalRules.length
			? '<p class="muted">Global rules from the fleet scan configuration: ' + globalRules.map((rule) => '<code>' + esc(rule) + '</code>').join(' ') + '.</p>'
			: '';
		return '<section class="exclude-rules"><div class="problem-heading"><div><strong>Exclusions</strong><p class="muted">Excluded directories stay in the checkout and remain available during verification.</p></div>'
			+ (capabilities.manageExclusions
				? '<button type="button" data-action="manage-exclusions" data-repository="' + esc(repo.name) + '">Manage exclusions</button>'
				: '')
			+ '</div>'
			+ localHtml + repoHtml + globalHtml + '</section>';
	}

	function originLabel(origin) {
		return origin === 'fleet-override'
			? 'Fleet override'
			: origin === 'repository'
				? 'Repository'
				: origin === 'system'
					? 'System'
					: origin === 'default'
						? 'Default'
						: 'Global';
	}

	function renderConfiguration(repo) {
		const configuration = repo.configuration;
		if (!configuration) {
			return '';
		}
		const rows = [
			'<dt>Repository config</dt><dd>' + (configuration.localConfig ? '<code>' + esc(configuration.localConfig) + '</code>' : 'Not present') + '</dd>',
		];
		if (configuration.description) {
			rows.push('<dt>Description</dt><dd>' + esc(configuration.description) + '</dd>');
		}
		if (configuration.skip) {
			rows.push('<dt>Skipped</dt><dd>' + esc(configuration.skip.reason) + ' <span class="scope-badge">' + esc(originLabel(configuration.skip.origin)) + '</span></dd>');
		}
		rows.push(
			'<dt>Discovery</dt><dd><code>' + esc(configuration.discovery.value.mode) + '</code> <span class="scope-badge">' + esc(originLabel(configuration.discovery.origin)) + '</span></dd>',
		);
		const verify = configuration.verify.command
			? configuration.verify.command.map(esc).join(' ')
			: 'Not configured';
		rows.push(
			'<dt>Verification</dt><dd><code>' + esc(verify) + '</code> <span class="scope-badge">' + esc(originLabel(configuration.verify.origin)) + '</span>'
				+ (configuration.verifyIgnored ? '<p class="muted">Repository verification commands are ignored until <code>repositories.trustRepositoryConfig</code> is enabled.</p>' : '')
				+ '</dd>',
		);
		if (configuration.verifyByProject.length) {
			const projects = configuration.verifyByProject
				.map((entry) => '<code>' + esc(entry.project) + '</code>: <code>' + esc(entry.command.join(' ')) + '</code> <span class="scope-badge">' + esc(originLabel(entry.origin)) + '</span>')
				.join('<br>');
			rows.push('<dt>Project verification</dt><dd>' + projects + '</dd>');
		}
		if (configuration.defers.length) {
			const defers = configuration.defers
				.map((entry) => '<code>' + esc(entry.rule.package) + '</code>' + (entry.rule.project ? ' in <code>' + esc(entry.rule.project) + '</code>' : '') + ' to <code>' + esc(entry.rule.to) + '</code>: ' + esc(entry.rule.reason) + ' <span class="scope-badge">' + esc(originLabel(entry.origin)) + '</span>')
				.join('<br>');
			rows.push('<dt>Deferrals</dt><dd>' + defers + '</dd>');
		}
		if ((configuration.acknowledgements || []).length) {
			const acknowledgements = configuration.acknowledgements
				.map((entry) => '<code>' + esc(entry.rule.package) + '</code>' + (entry.rule.project ? ' in <code>' + esc(entry.rule.project) + '</code>' : '') + ' declared as <code>' + esc(entry.rule.declared) + '</code>: ' + esc(entry.rule.reason) + ' <span class="scope-badge">' + esc(originLabel(entry.origin)) + '</span>')
				.join('<br>');
			rows.push('<dt>Acknowledgements</dt><dd>' + acknowledgements + '</dd>');
		}
		const detailKey = 'configuration:' + repo.name;
		return '<details class="technical repository-configuration" data-detail-key="' + esc(detailKey) + '"><summary data-detail-key="' + esc(detailKey) + '">Effective configuration</summary><dl>' + rows.join('') + '</dl></details>';
	}

	function counts(repo) {
		const report = repo.report;
		if (!report) {
			return 'Not scanned yet';
		}
		const review = report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length;
		const blocked = report.findings.filter((finding) => finding.status === 'blocked').length;
		const deferred = report.findings.filter((finding) => finding.status === 'deferred').length;
		const parts = [];
		if (report.totals.eligible > 0) {
			parts.push(report.totals.eligible + ' update' + (report.totals.eligible === 1 ? '' : 's'));
		}
		if (review > 0) {
			parts.push(review + ' review' + (review === 1 ? '' : 's'));
		}
		if (blocked > 0) {
			parts.push(blocked + ' waiting for compatibility');
		}
		if (deferred > 0) {
			parts.push(deferred + ' deferred');
		}
		const blockingCount = blockingProblemCount(report);
		if (blockingCount > 0) {
			parts.push(blockingCount + ' problem' + (blockingCount === 1 ? '' : 's'));
		}
		return parts.join(' · ') || statusLabels[report.status];
	}

	function matchesGitFilter(repo, filter) {
		if (!filter || filter === 'all') {
			return true;
		}
		const git = repo && repo.git;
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

	function repositorySortValue(repo, key) {
		const report = repo.report;
		const findings = report ? report.findings : [];
		if (key === 'status') {
			const status = report ? report.status : 'pending';
			return statusLabels[status] || status;
		}
		if (key === 'updates') {
			return report ? report.totals.eligible : -1;
		}
		if (key === 'attention') {
			const review = findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length;
			return review + (report ? blockingProblemCount(report) : 0);
		}
		if (key === 'release') {
			return report && report.latestRelease ? report.latestRelease.tag : '';
		}
		if (key === 'branch') {
			return (repo.git && repo.git.branch) || (report && report.defaultBranch) || '';
		}
		if (key === 'git') {
			const git = repo.git;
			return git ? (git.ready ? 'ready ' : 'blocked ') + (git.summary || git.state || '') : '';
		}
		if (key === 'ci') {
			return report && report.checks !== 'none' ? report.checks : '';
		}
		if (key === 'workingCopy') {
			return workingCopyCell(repo).label;
		}
		return repo.name;
	}

	function compareRepositories(left, right) {
		const leftValue = repositorySortValue(left, sortKey);
		const rightValue = repositorySortValue(right, sortKey);
		let comparison = typeof leftValue === 'number' && typeof rightValue === 'number'
			? leftValue - rightValue
			: String(leftValue).localeCompare(String(rightValue));
		if (comparison === 0) {
			comparison = left.name.localeCompare(right.name);
		} else if (sortDirection === 'desc') {
			comparison = -comparison;
		}
		return comparison;
	}

	function setSort(key) {
		if (sortKey === key) {
			sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
		} else {
			sortKey = key;
			sortDirection = 'asc';
		}
		renderRepositories();
		syncSelection();
	}

	function sortHeader(label, key, className) {
		const active = sortKey === key;
		const ariaSort = active ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none';
		const indicator = active ? (sortDirection === 'asc' ? '↑' : '↓') : '';
		return '<th scope="col"' + (className ? ' class="' + className + '"' : '') + ' aria-sort="' + ariaSort + '">'
			+ '<button type="button" class="sort-button" data-action="sort" data-sort="' + esc(key) + '">'
			+ esc(label) + '<span class="sort-indicator" aria-hidden="true">' + indicator + '</span></button></th>';
	}

	function applyFilters() {
		if (!state) {
			return;
		}
		const query = (searchInput.value || '').trim().toLowerCase();
		const filter = statusFilter.value;
		const gitFilter = gitStatusFilter ? gitStatusFilter.value : 'all';
		const showInactiveRepositories = showInactive || filter === 'skipped' || filter === 'unsupported';
		const visible = state.repositories.filter((repo) => {
			const report = repo.report;
			const status = report ? report.status : 'pending';
			const attention = attentionRepo(repo);
			if (!showInactiveRepositories && (status === 'skipped' || status === 'unsupported')) {
				return false;
			}
			let statusMatch = true;
			const projectStatuses = report ? report.projects.map((project) => projectStatus(report, project)) : [];
			if (filter === 'ready') {
				statusMatch = updateSelections(repo).length > 0;
			} else if (filter === 'blocked') {
				statusMatch = Boolean(report && report.findings.some((finding) => finding.status === 'blocked'));
			} else if (filter === 'attention') {
				statusMatch =
					attention ||
					projectStatuses.some((projectStatusValue) => ['updates', 'review', 'error'].includes(projectStatusValue));
			} else if (filter !== 'all') {
				statusMatch = status === filter || projectStatuses.includes(filter);
			}
			if (!statusMatch || !matchesGitFilter(repo, gitFilter)) {
				return false;
			}
			if (!query) {
				return true;
			}
			const text = [
				repo.name,
				report ? report.reason || '' : '',
				...(report ? report.projects.map((project) => project.path + ' ' + (project.manager || '') + ' ' + (project.status || '')) : []),
				...(report ? report.findings.map((finding) => finding.package + ' ' + finding.project) : []),
				...(report ? report.problems.map((problem) => problem.project + ' ' + problem.message) : []),
			].join(' ').toLowerCase();
			return text.includes(query);
		});
		visible.sort(compareRepositories);
		return visible;
	}

	function renderFinding(repo, finding) {
		const report = repo.report;
		const selectable = isSelectableFinding(finding) && gitReady(repo);
		const key = selectionKey(repo.name, finding.id, finding.target || null);
		const checked = selected.has(key) ? ' checked' : '';
		const selector = selectable
			? '<label class="select-box"><input type="checkbox" class="update-select" aria-label="Select ' + esc(finding.package) + ' in ' + esc(repo.name) + '" data-repository="' + esc(repo.name) + '" data-id="' + esc(finding.id) + '"' + checked + '><span class="visually-hidden">Select</span></label>'
			: '<span class="not-selectable">—</span>';
		const versionParts = versionSummaryParts(finding);
		const versions = versionParts.primary + versionParts.secondary;
		const details = findingDetailRows(finding);
		const detailKey = 'finding:' + repo.name + ':' + finding.id;
		const detailHtml = '<details class="technical" data-detail-key="' + esc(detailKey) + '"><summary data-detail-key="' + esc(detailKey) + '">Details</summary><dl>' + details.map((row) => '<dt>' + esc(row[0]) + '</dt><dd><code>' + esc(row[1]) + '</code></dd>').join('') + '</dl></details>';
		const actions = [];
		const canUpdate = capabilities.applyUpdates && finding.status === 'update' && repo.writable && !repo.busy && gitReady(repo) && blockingProblemCount(report) === 0 && finding.target;
		let rowBlocker = '';
		if (capabilities.applyUpdates && finding.status === 'update' && !canUpdate) {
			const blockers = updateBlockers(repo);
			rowBlocker = blockers[0] || 'Automatic update is not available.';
			actions.push('<button type="button" disabled title="' + esc(rowBlocker) + '">Update</button>');
		} else if (canUpdate) {
			actions.push('<button type="button" class="primary" data-action="update-one" data-repository="' + esc(repo.name) + '" data-id="' + esc(finding.id) + '" data-target="' + esc(finding.target) + '">Update</button>');
		}
		const action = finding.status === 'update'
			? (capabilities.applyUpdates ? (canUpdate ? 'Ready' : 'Compatible') : (findingLabels.update || 'Update'))
			: (findingLabels[finding.status] || finding.status);
		const showRowBlocker = capabilities.applyUpdates && rowBlocker && blockingProblemCount(report) === 0;
		return '<tr>'
			+ '<td class="select-cell">' + selector + '</td>'
			+ '<th scope="row" class="package-cell">' + esc(finding.package) + '<small>' + esc(sectionLabels[finding.section] || finding.section) + '</small></th>'
			+ '<td class="versions-cell">' + versions + '</td>'
			+ '<td class="action-cell"><span class="action action-' + esc(finding.status) + '">' + esc(action) + '</span><p class="reason">' + esc(finding.reason) + '</p>'
			+ (showRowBlocker ? '<p class="row-blocker">' + esc(rowBlocker) + '</p>' : '')
			+ (actions.length ? '<div class="row-actions">' + actions.join('') + '</div>' : '')
			+ detailHtml + '</td></tr>';
	}

	function projectProblemsFor(report, project) {
		if (!report) {
			return [];
		}
		const workspace = project && project.workspace;
		return report.problems.filter((problem) => problemSeverity(problem) !== 'info' && (problem.project === project.path || (workspace && problem.project === workspace)));
	}

	function projectStatus(report, project) {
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

	function renderLinkedToggle(report) {
		const linkedCount = report.findings.filter((finding) => finding.status === 'linked').length;
		if (linkedCount === 0) {
			return '';
		}
		return '<label class="toggle-label linked-toggle"><input type="checkbox" class="show-linked-toggle"' + (showLinked ? ' checked' : '') + '> <span>Show linked dependencies (' + linkedCount + ')</span></label>';
	}

	function renderProjects(repo) {
		const report = repo.report;
		if (!report) {
			return '';
		}
		const groups = new Map();
		for (const project of report.projects) {
			groups.set(project.path, []);
		}
		for (const finding of report.findings) {
			const group = groups.get(finding.project) || [];
			group.push(finding);
			groups.set(finding.project, group);
		}
		if (groups.size === 0) {
			return '<p class="muted">No projects were discovered.</p>';
		}
		const showHeadings = groups.size > 1;
		return [...groups].map(([path, allFindings]) => {
			const hiddenLinked = showLinked ? 0 : allFindings.filter((finding) => finding.status === 'linked').length;
			const findings = showLinked ? allFindings : allFindings.filter((finding) => finding.status !== 'linked');
			if (allFindings.length > 0 && findings.length === 0) {
				return '';
			}
			const project = report.projects.find((entry) => entry.path === path);
			const unsupported = project ? project.status === 'unsupported' : false;
			const problems = project ? projectProblemsFor(report, project) : [];
			const details = [];
			if (project) {
				if (project.workspace !== null && project.workspace !== undefined) {
					details.push('workspace root ' + project.workspace);
				}
				details.push(project.lockfile ? (project.workspace === '.' ? project.lockfile : (project.workspace || path) + '/' + project.lockfile) : unsupported ? 'not scanned' : 'no lockfile');
			}
			const rows = findings.length
				? findings.map((finding) => renderFinding(repo, finding)).join('')
				: '<tr><td colspan="4" class="muted">' + (unsupported ? 'Not scanned: ' + esc(problems[0] ? problems[0].message : 'No supported npm or pnpm configuration.') : 'No outdated dependencies.') + '</td></tr>';
			const heading = path === '.' ? 'Root project' : path;
			const linkedNote = hiddenLinked > 0 ? '<span class="muted"> · ' + hiddenLinked + ' linked hidden</span>' : '';
			const manager = project && project.manager ? project.manager : 'no manager';
			const summary = '<span class="muted">' + esc(manager + ' · ' + details.join(' · ')) + '</span>' + linkedNote + (unsupported ? '' : verificationHtml(project));
			const header = showHeadings
				? '<header class="project-header"><div><h4>' + esc(heading) + '</h4>' + summary + '</div></header>'
				: '<div class="project-meta">' + summary + '</div>';
			const selector = selectableFindings(repo).length > 0
				? '<label class="select-box" title="Select repository"><input type="checkbox" class="repo-select" aria-label="Select updates in ' + esc(repo.name) + '" data-repository="' + esc(repo.name) + '"><span class="visually-hidden">Select repository</span></label>'
				: '<span class="visually-hidden">Select</span>';
			return '<section class="project" data-project="' + esc(path) + '">' + header
				+ '<div class="table-scroll"><table class="outdated"><thead><tr><th class="select-cell">' + selector + '</th><th>Package</th><th>Versions</th><th>Action</th></tr></thead><tbody>' + rows + '</tbody></table></div></section>';
		}).join('');
	}

	function renderDeferRules(repo) {
		const localRules = repo.configuration
			? repo.configuration.defers.filter((entry) => entry.origin === 'repository')
			: [];
		if (repo.deferRules.length === 0 && localRules.length === 0) {
			return '';
		}
		const items = repo.deferRules.map((rule) => '<li><code>' + esc(rule.package) + '</code>' + (rule.project ? ' in <code>' + esc(rule.project) + '</code>' : '') + ' deferred to <code>' + esc(rule.to) + '</code>: ' + esc(rule.reason) + '</li>');
		const configuredItems = localRules.map((entry) => '<li><code>' + esc(entry.rule.package) + '</code>' + (entry.rule.project ? ' in <code>' + esc(entry.rule.project) + '</code>' : '') + ' deferred to <code>' + esc(entry.rule.to) + '</code>: ' + esc(entry.rule.reason) + ' <span class="scope-badge">Repository config</span></li>');
		return '<section class="defer-rules"><strong>Persistent defer rules</strong><ul>' + configuredItems.concat(items).join('') + '</ul></section>';
	}

	function renderMetadata(repo) {
		const report = repo.report;
		if (!report || !repo.url) {
			return '';
		}
		const rows = [
			'<dt>Branch</dt><dd>' + esc(report.defaultBranch) + '</dd>',
			'<dt>Last push</dt><dd>' + esc(formatTime(report.pushedAt)) + '</dd>',
			'<dt>Checks</dt><dd>' + esc(report.checks) + '</dd>',
		];
		if (report.latestRelease) {
			const commits = report.latestRelease.commitsSince;
			const count = commits === null || commits === undefined || commits === 0
				? ''
				: ' (' + (report.latestRelease.compareUrl
					? '<a href="' + esc(report.latestRelease.compareUrl) + '" target="_blank" rel="noreferrer">' + commits + (commits === 1 ? ' commit' : ' commits') + ' since</a>'
					: commits + (commits === 1 ? ' commit' : ' commits') + ' since') + ')';
			rows.push('<dt>Latest release</dt><dd><a href="' + esc(report.latestRelease.url) + '" target="_blank" rel="noreferrer">' + esc(report.latestRelease.tag) + '</a>' + count + '</dd>');
		}
		if (report.deployment) {
			rows.push('<dt>Deployment</dt><dd>' + esc(report.deployment.environment + ': ' + report.deployment.state + ' (' + formatTime(report.deployment.createdAt) + ')') + '</dd>');
		}
		const detailKey = 'metadata:' + repo.name;
		return '<details class="technical" data-detail-key="' + esc(detailKey) + '"><summary data-detail-key="' + esc(detailKey) + '">Repository metadata</summary><dl>' + rows.join('') + '</dl></details>';
	}

	function workingCopyLabel(repo) {
		if (!repo.localPath) {
			return '<span class="muted">No working copy available</span>';
		}
		if (repo.localKind === 'managed') {
			return repo.localReady
				? '<span class="muted">Managed working copy</span>'
				: '<span class="muted">Managed working copy (created on update)</span>';
		}
		if (repo.localKind === 'duplicate') {
			return '<span class="muted">Duplicate local working copies</span>';
		}
		if (repo.localKind === 'discovered') {
			return '<span class="muted">Discovered working copy</span>';
		}
		if (repo.localKind === 'configured' && !repo.localReady) {
			return '<span class="muted">Configured working copy missing</span>';
		}
		return '<span class="muted">Local path</span>';
	}

	function repositoryStatusHtml(report, status, activity, busy) {
		if (!report) {
			return '<span class="status status-pending">' + esc(activity || 'Not scanned') + '</span>';
		}
		return '<span class="status status-' + esc(status) + '">' + esc(statusLabels[status] || status) + '</span>'
			+ (busy && activity ? '<span class="status status-pending">' + esc(activity) + '</span>' : '');
	}

	function workingCopyCell(repo) {
		if (!repo.localPath) {
			return {label: 'None', kind: 'muted', title: 'No working copy available'};
		}
		if (repo.localKind === 'managed') {
			return repo.localReady
				? {label: 'Managed', kind: 'managed', title: repo.localPath}
				: {label: 'On demand', kind: 'muted', title: 'A local working copy will be created automatically on first update. ' + repo.localPath};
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

	function renderRepositoryRow(repo) {
		const report = repo.report;
		const status = report ? report.status : 'pending';
		const activity = activityLabel(repo);
		const selectableCount = selectableFindings(repo).length;
		const review = report ? report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length : 0;
		const updates = report ? report.totals.eligible : 0;
		const problems = report ? blockingProblemCount(report) : 0;
		const numberCell = (value) => (value > 0 ? String(value) : '<span class="muted">—</span>');
		const tags = [
			...(repo.private ? ['private'] : []),
			...(repo.archived ? ['archived'] : []),
			...(repo.fork ? ['fork'] : []),
		];
		const tagHtml = tags.length ? ' <span class="repo-tags">' + tags.map((tag) => '<span class="tag">' + esc(tag) + '</span>').join('') + '</span>' : '';
		const rawSelectable = report ? report.findings.filter(isSelectableFinding).length : 0;
		const gitBlock = gitBlocker(repo);
		const selector = gitBlock && rawSelectable > 0
			? '<label class="select-box" title="' + esc(gitBlock) + '"><input type="checkbox" class="repo-select" disabled aria-label="Select updates in ' + esc(repo.name) + '" data-repository="' + esc(repo.name) + '"><span class="visually-hidden">Select</span></label>'
			: selectableCount > 0
				? '<label class="select-box"><input type="checkbox" class="repo-select" aria-label="Select updates in ' + esc(repo.name) + '" data-repository="' + esc(repo.name) + '"><span class="visually-hidden">Select</span></label>'
				: '<span class="muted">—</span>';
		const workingCopy = workingCopyCell(repo);
		const expanded = projectsExpanded(repo);
		const projectToggle = repositoryHasProjectRows(repo)
			? '<button type="button" class="project-toggle" data-action="toggle-projects" data-repository="' + esc(repo.name) + '" aria-expanded="' + (expanded ? 'true' : 'false') + '" aria-label="' + (expanded ? 'Hide projects in ' : 'Show projects in ') + esc(repo.name) + '" title="' + (expanded ? 'Hide projects' : 'Show projects') + '"><span class="chevron" aria-hidden="true">▸</span></button>'
			: '';
		return '<tr class="repository-row" data-repository="' + esc(repo.name) + '">'
			+ '<td class="select-cell">' + selector + '</td>'
			+ '<th scope="row" class="repo-cell"><button type="button" class="repo-open" data-action="details" data-repository="' + esc(repo.name) + '">' + esc(repo.name) + '</button>' + projectToggle + tagHtml + '</th>'
			+ '<td><div class="repo-status-cell">' + repositoryStatusHtml(report, status, activity, repo.busy) + '</div></td>'
			+ '<td class="num-cell">' + numberCell(updates) + '</td>'
			+ '<td class="num-cell attention-cell">' + attentionCell(review, problems) + '</td>'
			+ '<td class="col-release release-cell">' + releaseCell(repo) + '</td>'
			+ '<td class="col-branch">' + branchCell(repo) + '</td>'
			+ '<td class="col-git git-cell">' + gitStatusCell(repo) + '</td>'
			+ '<td class="col-ci">' + (report && report.checks !== 'none' ? esc(report.checks) : '<span class="muted">—</span>') + '</td>'
			+ '<td class="col-working-copy"><span class="wc-badge wc-' + workingCopy.kind + '" title="' + esc(workingCopy.title) + '">' + esc(workingCopy.label) + '</span></td></tr>';
	}

	function renderProjectRow(repo, project) {
		const report = repo.report;
		const status = projectStatus(report, project);
		const findings = report ? report.findings.filter((finding) => finding.project === project.path) : [];
		const updates = findings.filter((finding) => finding.status === 'update').length;
		const review = findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length;
		const problems = projectProblemsFor(report, project).length;
		const numberCell = (value) => (value > 0 ? String(value) : '<span class="muted">—</span>');
		const label = project.path === '.' ? 'Root project' : project.path;
		const title = status === 'unsupported'
			? (projectProblemsFor(report, project)[0]?.message || 'No supported npm or pnpm configuration.')
			: '';
		return '<tr class="project-row" data-repository="' + esc(repo.name) + '" data-project="' + esc(project.path) + '">'
			+ '<td class="select-cell"><span class="muted">—</span></td>'
			+ '<th scope="row" class="repo-cell project-cell"><button type="button" class="repo-open" data-action="details" data-repository="' + esc(repo.name) + '">' + esc(label) + '</button></th>'
			+ '<td title="' + esc(title) + '">' + repositoryStatusHtml(report, status, '', false) + '</td>'
			+ '<td class="num-cell">' + numberCell(updates) + '</td>'
			+ '<td class="num-cell attention-cell">' + attentionCell(review, problems) + '</td>'
			+ '<td class="col-release"><span class="muted">—</span></td>'
			+ '<td class="col-branch"><span class="muted">—</span></td>'
			+ '<td class="col-git"><span class="muted">—</span></td>'
			+ '<td class="col-ci"><span class="muted">—</span></td>'
			+ '<td class="col-working-copy"><span class="muted">—</span></td></tr>';
	}

	function projectRows(repo) {
		if (!repositoryHasProjectRows(repo) || !projectsExpanded(repo)) {
			return '';
		}
		return repo.report.projects.map((project) => renderProjectRow(repo, project)).join('');
	}

	function renderRepository(repo) {
		const report = repo.report;
		const status = report ? report.status : 'pending';
		const activity = activityLabel(repo);
		const eligible = capabilities.applyUpdates ? updateSelections(repo) : [];
		const blockers = capabilities.applyUpdates ? updateBlockers(repo) : [];
		const repoPayload = selectedPayloads().filter((item) => item.repository === repo.name);
		const repoCliBlocked = dashboardCliBlockReason(repoPayload) !== '';
		const canRefresh = report ? report.status !== 'skipped' || repo.configuration?.skip?.origin === 'repository' : true;
		const canUpdateRepo = repo.writable && !repo.busy && gitReady(repo) && report && blockingProblemCount(report) === 0 && eligible.length > 0;

		const canInspect = repo.localPath !== null && repo.localReady && report !== null && report.projects.length > 0 && !repo.busy;
		const meta = [
			report ? esc(report.defaultBranch) : '',
			workingCopyLabel(repo),
			...(repo.private ? ['private'] : []),
			...(repo.archived ? ['archived'] : []),
			...(repo.fork ? ['fork'] : []),
			...(report && report.checks !== 'none' ? ['CI ' + esc(report.checks)] : []),
		].filter(Boolean);
		const blockingCount = report ? blockingProblemCount(report) : 0;
		const reviewCount = report ? report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length : 0;
		const blockedCount = report ? report.findings.filter((finding) => finding.status === 'blocked').length : 0;
		const compatibleCount = report ? report.findings.filter((finding) => finding.status === 'update').length : 0;
		const readyCount = report && blockingCount === 0 && repo.writable && !repo.busy && gitReady(repo) ? compatibleCount : 0;
		const summaryMetrics = report
			? '<div class="repo-summary-metrics" aria-label="Repository dependency summary">'
				+ (capabilities.applyUpdates
					? '<span><strong>' + readyCount + '</strong><small>Ready</small></span>'
						+ '<span><strong>' + Math.max(0, compatibleCount - readyCount) + '</strong><small>Compatible</small></span>'
					: '<span><strong>' + compatibleCount + '</strong><small>Compatible updates</small></span>')
				+ '<span><strong>' + reviewCount + '</strong><small>Review</small></span>'
				+ '<span><strong>' + blockedCount + '</strong><small>Waiting for compatibility</small></span>'
				+ '<span><strong>' + blockingCount + '</strong><small>Problems</small></span>'
				+ '</div>'
			: '';
		const readiness = !capabilities.applyUpdates
			? ''
			: blockers.length
				? '<div class="repo-blockers"><strong>' + (compatibleCount > 0 ? 'Automatic updates temporarily unavailable' : 'Automatic updates unavailable') + '</strong><ul>' + blockers.map((blocker) => '<li>' + esc(blocker) + '</li>').join('') + '</ul></div>'
				: eligible.length > 0
					? '<div class="repo-ready">' + eligible.length + ' compatible update' + (eligible.length === 1 ? '' : 's') + ' ready to apply.</div>'
					: '';
		const warningKey = 'warnings:' + repo.name;
		const warnings = report && report.warnings.length
			? '<details class="technical" data-detail-key="' + esc(warningKey) + '"><summary data-detail-key="' + esc(warningKey) + '">Metadata warnings (' + report.warnings.length + ')</summary><ul>' + report.warnings.map((warning) => '<li>' + esc(warning) + '</li>').join('') + '</ul></details>'
			: '';
		const updateTitle = canUpdateRepo ? '' : ' title="' + esc(blockers[0] || 'No eligible automatic updates.') + '"';
		const urlLine = repo.url
			? '<p class="repo-url"><span class="muted">GitHub</span> <a href="' + esc(repo.url) + '" rel="noreferrer">' + esc(repo.url) + '</a><button type="button" class="copy-path" data-action="copy-path" data-path="' + esc(repo.url) + '" title="Copy GitHub URL" aria-label="Copy GitHub URL ' + esc(repo.url) + '">Copy URL</button></p>'
			: '';
		const pathLine = repo.localPath
			? '<p class="repo-path"><button type="button" class="copy-path" data-action="copy-path" data-path="' + esc(repo.localPath) + '" title="Copy path" aria-label="Copy path ' + esc(repo.localPath) + '"><code>' + esc(repo.localPath) + '</code></button></p>'
			: '';
		return '<section class="repository-detail" data-repository="' + esc(repo.name) + '">'
			+ '<div class="repo-detail-head"><div class="repo-heading">' + repositoryStatusHtml(report, status, activity, repo.busy) + '</div>'
			+ '<span class="repo-counts">' + esc(counts(repo)) + '</span></div>'
			+ '<p class="repo-meta muted">' + meta.join(' · ') + '</p>'
			+ urlLine
			+ pathLine
			+ '<div class="repo-toolbar"><div class="repo-links">'
			+ (repo.writable
				? '<span class="muted' + (gitReady(repo) ? '' : ' git-warning') + '">'
					+ (gitReady(repo)
						? (repo.localReady ? 'Local updates enabled' : 'Working copy will be created on update')
						: 'Local updates blocked')
					+ '</span>'
				: '<span class="muted">Read-only</span>')
			+ (repo.scannedAt ? '<span class="muted">Scanned ' + esc(formatTime(repo.scannedAt)) + '</span>' : '')
			+ '</div><div class="repo-actions">'
			+ (capabilities.refreshRepositories
				? '<button type="button" data-action="refresh" data-repository="' + esc(repo.name) + '"' + (!canRefresh || repo.busy ? ' disabled' : '') + '>Refresh</button>'
				: '')
			+ (capabilities.applyUpdates
				? '<button type="button" class="primary" data-action="update-repo" data-repository="' + esc(repo.name) + '"' + (!canUpdateRepo ? ' disabled' : '') + updateTitle + '>Update repository</button>'
				: '')
			+ (capabilities.inspectChanges
				? '<button type="button" data-action="changes" data-repository="' + esc(repo.name) + '"' + (!canInspect ? ' disabled' : '') + '>View changes</button>'
				: '')
			+ (capabilities.copyPromptAndCommands
				? '<button type="button" data-action="copy-repo-ai" data-repository="' + esc(repo.name) + '"' + (repoPayload.length ? '' : ' disabled') + '>Copy AI prompt</button>'
					+ '<button type="button" data-action="copy-repo-cli" data-repository="' + esc(repo.name) + '"' + (repoPayload.length && !repoCliBlocked ? '' : ' disabled') + '>Copy CLI commands</button>'
				: '')
			+ '</div></div>'
			+ summaryMetrics
			+ readiness
			+ (report ? renderProblems(report, repo) : '')
			+ renderConfiguration(repo)
			+ (report ? renderLinkedToggle(report) : '')
			+ renderProjects(repo)
			+ renderExcludeRules(repo)
			+ renderDeferRules(repo)
			+ warnings + renderMetadata(repo)
			+ '</section>';
	}

	function renderRepositories() {
		const visible = applyFilters();
		if (!visible) {
			return;
		}
		const scrollY = window.scrollY;
		const hiddenClass = columnKeys.filter((key) => hiddenColumns.has(key)).map((key) => ' hide-' + key).join('');
		const header = '<tr><th class="select-cell"><span class="visually-hidden">Select</span></th>'
			+ sortHeader('Repository / Project', 'name', '')
			+ sortHeader('Status', 'status', '')
			+ sortHeader('Updates', 'updates', 'num-cell')
			+ sortHeader('Attention', 'attention', 'num-cell attention-cell')
			+ sortHeader('Release', 'release', 'col-release')
			+ sortHeader('Branch', 'branch', 'col-branch')
			+ sortHeader('Git status', 'git', 'col-git')
			+ sortHeader('CI', 'ci', 'col-ci')
			+ sortHeader('Working copy', 'workingCopy', 'col-working-copy')
			+ '</tr>';
		replaceContainerHtml(
			repositoriesEl,
			visible.length
				? '<div class="repo-table-scroll"><table class="repo-table' + hiddenClass + '"><thead>' + header + '</thead><tbody>'
					+ visible.map((repo) => renderRepositoryRow(repo) + projectRows(repo)).join('')
					+ '</tbody></table></div>'
				: '<p class="muted">' + (state.repositories.length === 0 ? 'No repositories were found.' : 'No repositories match the current filters.') + '</p>',
		);
		if (repositoryCountEl) {
			repositoryCountEl.textContent = 'Showing ' + visible.length + ' of ' + state.repositories.length + ' repositories';
		}
		if (clearFiltersButton) {
			const active = hasActiveFilters();
			clearFiltersButton.hidden = !active;
			clearFiltersButton.disabled = !active;
		}
		syncMetricFilterStates();
		window.scrollTo(0, scrollY);
	}

	function repositoryOperationLogs(job, repoName) {
		return (job.logs || []).filter((line) => line.startsWith(repoName + ':') || line.startsWith('! ' + repoName + ':'));
	}

	function renderRepositoryOperation(repo) {
		const jobs = state && Array.isArray(state.jobs) ? state.jobs : [];
		const job = jobs.find(
			(candidate) => candidate.repositoryNames.includes(repo.name) && !(candidate.kind === 'refresh' && candidate.label === 'Initial refresh'),
		);
		if (!job) {
			return '';
		}
		const active = job.status === 'queued' || job.status === 'running';
		const failures = job.result && Array.isArray(job.result.failures) ? job.result.failures.filter((failure) => failure.repository === repo.name) : [];
		const changedFiles = job.result && Array.isArray(job.result.changedFiles) ? job.result.changedFiles.filter((file) => file.repository === repo.name) : [];
		const logs = repositoryOperationLogs(job, repo.name);
		const actions = [];
		if (active) {
			actions.push('<button type="button" class="danger" data-action="cancel-job" data-job="' + esc(job.id) + '">Cancel</button>');
		} else if (job.status === 'failed' || job.status === 'cancelled') {
			actions.push('<button type="button" data-action="retry-job" data-job="' + esc(job.id) + '">Retry</button>');
		}
		const progress = active
			? '<progress max="' + Math.max(1, job.progress.total) + '" value="' + Math.min(job.progress.completed, Math.max(1, job.progress.total)) + '" aria-label="Repository operation progress"></progress>'
			: '';
		const failureHtml = failures.length
			? '<ul class="repo-operation-failures">' + failures.map((failure) => '<li><strong>Update failed</strong> ' + formatFailureMessage(failure.message) + '</li>').join('') + '</ul>'
			: '';
		const changedHtml = changedFiles.length
			? '<p class="repo-operation-changed">Changed: ' + changedFiles.map((file) => '<code>' + esc(file.path) + '</code>').join(' ') + '</p>'
			: '';
		const logKey = 'logs:' + repo.name + ':' + job.id;
		const logsHtml = logs.length
			? '<details class="technical" data-detail-key="' + esc(logKey) + '"><summary data-detail-key="' + esc(logKey) + '">Operation logs (' + logs.length + ')</summary>'
				+ '<div class="operation-log-toolbar"><button type="button" data-action="copy-logs" data-job="' + esc(job.id) + '" data-repository="' + esc(repo.name) + '">Copy logs</button></div>'
				+ '<pre>' + esc(logs.join('\\n')) + '</pre></details>'
			: '';
		const liveOutput = job.kind === 'update' && active ? logs.slice(-10) : [];
		const liveOutputHtml = liveOutput.length
			? '<pre class="operation-output" aria-label="Live command output">' + esc(liveOutput.join('\\n')) + '</pre>'
			: '';
		return '<section class="repository-operation operation-' + esc(job.status) + '" aria-label="Repository operation">'
			+ '<div class="repo-operation-head"><span class="status status-' + esc(job.status) + '">' + esc(jobStatusLabels[job.status] || job.status) + '</span>'
			+ '<strong>' + esc(job.label) + '</strong><div class="repo-operation-actions">' + actions.join('') + '</div></div>'
			+ progress
			+ liveOutputHtml + '<p class="repo-operation-message">' + esc(job.message || jobStatusLabels[job.status]) + '</p>'
			+ failureHtml + changedHtml + logsHtml
			+ '</section>';
	}

	function renderRepositoryDetails(repo) {
		drawerTitle.textContent = repo.name;
		replaceContainerHtml(drawerBody, renderRepositoryOperation(repo) + renderRepository(repo));
	}

	function openRepositoryDetails(name, trigger) {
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

	function closeRepositoryDetails() {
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
		if (returnFocus && typeof returnFocus.focus === 'function') {
			returnFocus.focus();
		}
	}

	function formatElapsed(milliseconds) {
		const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
		const minutes = Math.floor(totalSeconds / 60);
		const seconds = totalSeconds % 60;
		return (minutes > 0 ? minutes + 'm ' : '') + seconds + 's';
	}

	function formatEta(elapsed, completed, total) {
		if (completed <= 0 || total <= 0) {
			return 'calculating…';
		}
		const remaining = Math.max(0, total - completed);
		const remainingMilliseconds = Math.ceil((Math.max(0, elapsed) * remaining) / completed / 1000) * 1000;
		return formatElapsed(remainingMilliseconds);
	}

	function renderOperationProgress() {
		const active = capabilities.observeJobs ? activeJobs() : [];
		if (active.length === 0) {
			operationProgressEl.hidden = true;
			replaceContainerHtml(operationProgressEl, '');
			return;
		}
		const now = Date.now();
		operationProgressEl.hidden = false;
		replaceContainerHtml(
			operationProgressEl,
			active.map((job) => {
				const total = Math.max(1, job.progress.total || job.repositoryNames.length || 1);
				const completed = job.progress.completed || 0;
				const percent = Math.min(100, Math.round((completed / total) * 100));
				const activeNames = job.progress.active || [];
				const started = Date.parse(job.startedAt || job.createdAt) || now;
				const elapsed = now - started;
				const liveOutput = job.kind === 'update' && Array.isArray(job.logs) ? job.logs.slice(-10) : [];
				const detail = liveOutput.length
					? '<pre class="operation-output" aria-label="Live command output">' + esc(liveOutput.join('\\n')) + '</pre>'
					: '<p>' + (activeNames.length && job.kind === 'refresh' ? 'Currently scanning: ' + esc(activeNames.join(', ')) : esc(job.message || jobStatusLabels[job.status])) + '</p>';
				const detailKey = 'operation:' + job.id;
				return '<div class="operation-row">'
					+ '<div class="operation-head"><div class="operation-title"><strong>' + esc(job.label) + '</strong><span class="status status-' + esc(job.status) + '">' + esc(jobStatusLabels[job.status]) + '</span></div>'
					+ '<progress max="' + total + '" value="' + Math.min(completed, total) + '" aria-label="' + esc(job.label) + ' progress"></progress>'
					+ '<div class="operation-meta">'
					+ '<span class="muted">' + completed + ' / ' + total + ' repositories · ' + percent + '%</span>'
					+ '<span class="muted">Elapsed <span class="elapsed" data-started="' + started + '">' + esc(formatElapsed(elapsed)) + '</span></span>'
					+ '<span class="muted">ETA <span class="eta" data-started="' + started + '" data-completed="' + completed + '" data-total="' + total + '">' + esc(formatEta(elapsed, completed, total)) + '</span></span>'
					+ '</div>'
					+ '<button type="button" class="danger" data-action="cancel-job" data-job="' + esc(job.id) + '">Cancel</button></div>'
					+ '<details class="operation-details" data-detail-key="' + esc(detailKey) + '"><summary data-detail-key="' + esc(detailKey) + '">Details</summary>'
					+ detail
					+ '</details>'
					+ '</div>';
			}).join(''),
		);
	}

	function syncSelection() {
		if (!state) {
			return;
		}
		const allSelectable = state.repositories.flatMap((repo) =>
			selectableFindings(repo).map((finding) => ({repo, finding, key: selectionKey(repo.name, finding.id, finding.target || null)})),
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
			selectFleet.textContent = 'Select whole fleet (' + allSelectable.length + ')';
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
				list.length + ' selected'
				+ (hiddenSelected > 0 ? ' · ' + hiddenSelected + ' outside current view' : '')
				+ (capabilities.applyUpdates ? ' · ' + eligibleUpdates.length + ' ready to update' : '');
		}
		if (updateSelected) {
			updateSelected.disabled = eligibleUpdates.length === 0;
		}
		if (copyPrompt) {
			copyPrompt.disabled = list.length === 0;
		}
		const payload = selectedPayloads();
		const blockedReason = payload.length ? dashboardCliBlockReason(payload) : '';
		if (selectCompatible) {
			const compatibleCount = capabilities.applyUpdates
				? visibleUpdateSelections().length
				: visibleSelectableEntries().filter(({repo, finding}) => finding.status === 'update' && repo.localPath !== null).length;
			selectCompatible.disabled = compatibleCount === 0;
		}
		const fleetUpdates = updateSelections();
		const visibleUpdates = visibleUpdateSelections();
		if (updateAll) {
			updateAll.textContent = hasActiveFilters() ? 'Update visible (' + visibleUpdates.length + ')' : 'Update all (' + fleetUpdates.length + ')';
			updateAll.disabled = visibleUpdates.length === 0;
		}
		if (updateFleet) {
			updateFleet.hidden = !hasActiveFilters();
			updateFleet.textContent = 'Update whole fleet (' + fleetUpdates.length + ')';
			updateFleet.disabled = fleetUpdates.length === 0;
		}
		if (copyCommands) {
			copyCommands.disabled = !payload.length || blockedReason !== '';
		}
		const syncInput = (input, repo, findings) => {
			const count = findings.filter((finding) => selected.has(selectionKey(repo.name, finding.id, finding.target || null))).length;
			input.checked = findings.length > 0 && count === findings.length;
			input.indeterminate = count > 0 && count < findings.length;
			input.disabled = findings.length === 0;
		};
		forEachRepositoryElement('.update-select', (input) => {
			const repo = repoByName(input.dataset.repository);
			const finding = repo ? findingFor(repo.name, input.dataset.id) : undefined;
			if (repo && finding) {
				input.checked = selected.has(selectionKey(repo.name, finding.id, finding.target || null));
				input.indeterminate = false;
			}
		});
		forEachRepositoryElement('.repo-select', (input) => {
			const repo = repoByName(input.dataset.repository);
			if (repo) {
				syncInput(input, repo, selectableFindings(repo));
			}
		});
		forEachRepositoryElement('[data-action="copy-repo-ai"], [data-action="copy-repo-cli"]', (button) => {
			const repoPayload = payload.filter((item) => item.repository === button.dataset.repository);
			button.disabled =
				!repoPayload.length || (button.dataset.action === 'copy-repo-cli' && dashboardCliBlockReason(repoPayload) !== '');
		});
		if (document.body && document.body.classList) {
			document.body.classList.toggle('has-selection', list.length > 0);
		}
		const hints = [];
		const warningParts = [];
		const requiringReview = list.filter((item) => item.status !== 'update').length;
		if (requiringReview > 0) {
			warningParts.push(requiringReview + (requiringReview === 1 ? ' requires review' : ' require review'));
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

	function renderMetrics() {
		const reports = state.repositories.map((repo) => repo.report).filter(Boolean);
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
		const setMetric = (selector, value) => {
			const element = document.querySelector(selector);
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

	function syncMetricFilterStates() {
		if (!state || typeof document.querySelectorAll !== 'function') {
			return;
		}
		const query = (searchInput.value || '').trim();
		const status = statusFilter.value;
		const git = gitStatusFilter ? gitStatusFilter.value : 'all';
		for (const button of document.querySelectorAll('button[data-metric]')) {
			const metric = button.dataset ? button.dataset.metric : '';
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

	function applyMetricFilter(metric) {
		if (!state) {
			return;
		}
		searchInput.value = '';
		if (metric === 'git') {
			statusFilter.value = 'all';
			if (gitStatusFilter) {
				gitStatusFilter.value = 'attention';
			}
		} else {
			const allowed = ['ready', 'updates', 'review', 'blocked', 'errors'];
			statusFilter.value = allowed.includes(metric) ? metric : 'all';
			if (gitStatusFilter) {
				gitStatusFilter.value = 'all';
			}
		}
		handleFiltersChanged();
	}

	function render() {
		if (!state) {
			return;
		}
		const active = activeJobs();
		const lastFinished = state.jobs
			.map((job) => job.finishedAt)
			.filter(Boolean)
			.sort()
			.at(-1);
		const pageMeta = document.querySelector('#page-meta');
		if (pageMeta) {
			pageMeta.textContent = capabilities.observeJobs
				? state.owner + ' · ' + state.root + (active.length ? ' · scanning in progress' : ' · all scans complete') + (lastFinished ? ' · last operation ' + formatTime(lastFinished) : '')
				: state.owner + (state.root && state.root !== state.owner ? ' · ' + state.root : '') + ' · generated ' + formatTime(state.generatedAt);
		}
		renderMetrics();
		updateHiddenRepositoryCount();
		renderOperationProgress();
		if (capabilities.refreshRepositories) {
			const refreshBusy = state.jobs.some((job) => (job.status === 'queued' || job.status === 'running') && job.kind === 'refresh' && job.repositoryNames.length > 1);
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

	function applyState(next) {
		state = next;
		pruneSelection();
		render();
	}

	function openModal(title, html, options) {
		const settings = options || {};
		modalTitle.textContent = title;
		modalBody.innerHTML = html;
		modalError.textContent = '';
		modalError.hidden = true;
		modalAction = settings.onConfirm || null;
		modalConfirm.hidden = !modalAction;
		modalConfirm.textContent = settings.confirmLabel || 'Confirm';
		modalConfirm.disabled = false;
		modalConfirm.className = settings.danger ? 'danger' : 'primary';
		modalCancel.textContent = modalAction ? 'Cancel' : 'Close';
		modal.hidden = false;
		const focusTarget = modalBody.querySelector('input, textarea, select') || modalConfirm;
		if (focusTarget && !focusTarget.hidden) {
			focusTarget.focus();
		}
	}

	function closeModal() {
		modal.hidden = true;
		modalAction = null;
		modalBody.innerHTML = '';
		modalError.textContent = '';
	}

	async function confirmModal() {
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

	function openUpdateConfirmation(selections) {
		const valid = selections.filter((item) => item && item.target);
		if (!valid.length) {
			setNotice('No eligible local updates are available for this action.', 'error');
			return;
		}
		const verifications = new Map();
		const rows = valid.map((item) => {
			const repo = repoByName(item.repository);
			const finding = findingFor(item.repository, item.id);
			const pkg = finding ? finding.package : item.id;
			const from = finding ? (finding.current || finding.declared) : '?';
			const replacement = finding ? (finding.replacement || finding.target) : item.target;
			if (repo && finding) {
				const key = repo.name + '|' + finding.project;
				if (!verifications.has(key)) {
					const project = repo.report ? repo.report.projects.find((entry) => entry.path === finding.project) : undefined;
					verifications.set(key, {
						repository: repo.name,
						project: finding.project,
						branch: repo.git && repo.git.branch ? repo.git.branch : repo.report ? repo.report.defaultBranch : '',
						command: project && project.verify && project.verify.length ? project.verify.join(' ') : 'Not configured',
						warning: project && project.verifyWarning ? project.verifyWarning : '',
					});
				}
			}
			return '<li><strong>' + esc(repo ? repo.name : item.repository) + '</strong> · ' + esc(pkg) + ': <code>' + esc(from) + '</code> → <code>' + esc(item.target) + '</code>' + (replacement && replacement !== item.target ? ' <span class="muted">(declaration ' + esc(replacement) + ')</span>' : '') + '</li>';
		}).join('');
		const verificationRows = [...verifications.values()]
			.map((entry) => '<li><strong>' + esc(entry.repository) + '</strong>' + (entry.project !== '.' ? ' · ' + esc(entry.project) : '') + (entry.branch ? ' · branch <code>' + esc(entry.branch) + '</code>' : '') + ': <code>' + esc(entry.command) + '</code>' + (entry.warning ? ' <span class="muted">(' + esc(entry.warning) + ')</span>' : '') + '</li>')
			.join('');
		openModal(
			'Confirm dependency updates',
			'<p>Dependency-maintainer will rescan each selected repository, update the selected dependency files in the local working copy, and run the displayed verification. Only verified changes are committed as <code>chore(deps): update dependencies</code> and pushed to each repository’s current branch. A failed update leaves the working copy as it was at the failure for manual recovery; if a push fails after a verified commit, that commit remains local for retry.</p><ul class="update-preview">'
				+ rows
				+ '</ul><p>Verification and push destination:</p><ul class="update-preview">'
				+ verificationRows
				+ '</ul>',
			{
				confirmLabel: 'Update ' + valid.length + ' dependenc' + (valid.length === 1 ? 'y' : 'ies'),
				onConfirm: async () => {
					const result = await api('/api/update', {method: 'POST', body: {selection: valid.map((item) => ({repository: item.repository, id: item.id, target: item.target}))}});
					acceptQueuedJob(result);
					setNotice('Update queued. Progress appears in the active operations banner.', 'ok');
				},
			},
		);
	}

	function exclusionInputPaths() {
		const paths = [];
		for (const input of document.querySelectorAll('input[data-exclusion-suggestion]:checked')) {
			paths.push(input.value);
		}
		const manual = document.querySelector('#exclude-paths');
		if (manual && manual.value) {
			for (const line of String(manual.value).split('\\n')) {
				const value = line.trim();
				if (value) {
					paths.push(value);
				}
			}
		}
		return [...new Set(paths)];
	}

	function renderExclusionPreview(preview) {
		const target = document.querySelector('#exclude-preview');
		if (!target || !preview) {
			return;
		}
		const removed = preview.removedProjects && preview.removedProjects.length
			? preview.removedProjects.map((path) => '<code>' + esc(path) + '</code>').join(' ')
			: 'None';
		const remaining = preview.remainingProblems && preview.remainingProblems.length
			? '<ul>' + preview.remainingProblems.map((problem) => '<li><code>' + esc(problem.project) + '</code>: ' + esc(problem.message) + '</li>').join('') + '</ul>'
			: 'None';
		target.innerHTML = '<strong>Projected impact</strong><dl>'
			+ '<dt>Managed projects</dt><dd>' + preview.current.projects + ' → ' + preview.projected.projects + '</dd>'
			+ '<dt>Blocking problems</dt><dd>' + preview.current.problems + ' → ' + preview.projected.problems + '</dd>'
			+ '<dt>Projects outside discovery</dt><dd>' + removed + '</dd>'
			+ '<dt>Remaining problems</dt><dd>' + remaining + '</dd>'
			+ '</dl>';
		target.hidden = false;
	}

	async function previewExclusions(repoName) {
		const paths = exclusionInputPaths();
		if (!paths.length) {
			setNotice('Select or enter at least one exclusion path.', 'error');
			return;
		}
		const target = document.querySelector('#exclude-preview');
		if (target) {
			target.hidden = false;
			target.innerHTML = '<p class="muted">Calculating discovery impact…</p>';
		}
		try {
			const preview = await api('/api/exclude/preview', {method: 'POST', body: {repository: repoName, paths: paths}});
			renderExclusionPreview(preview);
		} catch (error) {
			if (target) {
				target.innerHTML = '<p class="modal-error">' + esc(error instanceof Error ? error.message : String(error)) + '</p>';
			}
		}
	}

	function openManageExclusions(repoName, defaultPath) {
		const repo = repoByName(repoName);
		if (!repo) {
			return;
		}
		const rules = repo.excludeRules || [];
		const rulesHtml = rules.length
			? rules.map((rule) => '<div class="exclusion-rule-row"><code>' + esc(rule) + '</code>'
				+ '<button type="button" data-action="edit-exclude" data-repository="' + esc(repoName) + '" data-path="' + esc(rule) + '">Edit</button>'
				+ '<button type="button" data-action="remove-exclude" data-repository="' + esc(repoName) + '" data-path="' + esc(rule) + '">Restore</button></div>').join('')
			: '<p class="muted">No repository-specific exclusions are configured.</p>';
		const suggestions = repo.report ? suggestedExclusions(repo.report) : [];
		const suggestionHtml = suggestions.length
			? '<div class="exclusion-list">' + suggestions.map((suggestion) => {
				const already = rules.some((rule) => suggestion.path === rule || suggestion.path.startsWith(rule + '/'));
				return '<label class="exclusion-option"><input type="checkbox" data-exclusion-suggestion value="' + esc(suggestion.path) + '"' + (already ? ' checked disabled' : '') + '>'
					+ '<span><code>' + esc(suggestion.path) + '</code> · ' + suggestion.count + ' problem' + (suggestion.count === 1 ? '' : 's')
					+ '<small>' + esc(suggestion.reasons.join(' · ')) + '</small></span></label>';
			}).join('') + '</div>'
			: '<p class="muted">No suggested exclusions. This diagnostic cannot be resolved by excluding a directory.</p>';
		const initial = String(defaultPath || '').replace(/^\\.\\/+/u, '').replace(/\\/+$/u, '');
		const html = '<p>Excluded directories are skipped only during dependency discovery in <strong>' + esc(repoName) + '</strong>. They remain in the checkout and are still available during verification and staging.</p>'
			+ '<h4>Configured repository exclusions</h4>' + rulesHtml
			+ '<h4>Suggested exclusions</h4>' + suggestionHtml
			+ '<label for="exclude-paths">Additional relative directory paths (one per line)</label>'
			+ '<textarea id="exclude-paths" autocomplete="off">' + esc(initial) + '</textarea>'
			+ '<p class="muted">Paths are relative to the repository root. Glob characters are not accepted here.</p>'
			+ '<div class="repo-actions"><button type="button" data-action="preview-exclusions" data-repository="' + esc(repoName) + '">Preview impact</button></div>'
			+ '<div id="exclude-preview" class="exclusion-preview" hidden></div>';
		openModal('Manage discovery exclusions', html, {
			confirmLabel: 'Save and refresh',
			onConfirm: async () => {
				const paths = exclusionInputPaths();
				if (!paths.length) {
					throw new Error('Select or enter at least one exclusion path.');
				}
				const result = await api('/api/exclude', {method: 'POST', body: {repository: repoName, paths: paths}});
				acceptQueuedJob(result);
				setNotice(paths.length + ' exclusion' + (paths.length === 1 ? '' : 's') + ' saved. Refreshing ' + repoName + '.', 'ok');
			},
		});
	}

	function openExclude(repoName, defaultPath) {
		openManageExclusions(repoName, defaultPath);
	}

	function openEditExclude(repoName, previousPath) {
		const html = '<p>Change the repository-specific exclusion <code>' + esc(previousPath) + '</code>.</p>'
			+ '<label for="exclude-path">Relative directory path inside the repository</label>'
			+ '<input type="text" id="exclude-path" value="' + esc(previousPath) + '" autocomplete="off">';
		openModal('Edit discovery exclusion', html, {
			confirmLabel: 'Save and refresh',
			onConfirm: async () => {
				const value = document.querySelector('#exclude-path').value.trim();
				const result = await api('/api/exclude', {method: 'PUT', body: {repository: repoName, previousPath: previousPath, path: value}});
				acceptQueuedJob(result);
				setNotice('Exclusion updated. Refreshing ' + repoName + '.', 'ok');
			},
		});
	}

	function confirmRemoveExclude(repoName, path) {
		openModal('Restore excluded directory', '<p>Remove the exclusion <code>' + esc(path) + '</code> and rediscover projects under it in <strong>' + esc(repoName) + '</strong>?</p>', {
			confirmLabel: 'Restore and refresh',
			danger: true,
			onConfirm: async () => {
				const result = await api('/api/exclude', {method: 'DELETE', body: {repository: repoName, path: path}});
				acceptQueuedJob(result);
				setNotice('Exclusion removed. Refreshing ' + repoName + '.', 'ok');
			},
		});
	}

	async function showChanges(repoName) {
		openModal('Uncommitted changes in ' + repoName, '<p class="muted">Loading…</p>', {});
		try {
			const result = await api('/api/repositories/' + encodeURIComponent(repoName) + '/changes');
			if (modal.hidden) {
				return;
			}
			const files = result.files.length ? '<p class="muted">Changed project files: ' + result.files.map((file) => '<code>' + esc(file) + '</code>').join(' ') + '</p>' : '';
			modalBody.innerHTML = result.diff.trim()
				? files + '<pre>' + esc(result.diff) + '</pre>'
				: '<p class="muted">No uncommitted manifest or lockfile changes compared with HEAD.</p>';
		} catch (error) {
			modalBody.innerHTML = '<p class="modal-error">' + esc(error instanceof Error ? error.message : String(error)) + '</p>';
		}
	}

	function selectedEligibleUpdates() {
		const list = selectedList();
		const eligible = new Map(updateSelections().map((item) => [selectionKey(item.repository, item.id, item.target), item]));
		return list.map((item) => eligible.get(selectionKey(item.repository, item.id, item.target))).filter(Boolean);
	}

	async function copyText(text) {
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

	function closeRefreshMenu() {
		if (refreshMenu && refreshToggle && !refreshMenu.hidden) {
			refreshMenu.hidden = true;
			refreshToggle.setAttribute('aria-expanded', 'false');
		}
	}

	function toggleRefreshMenu() {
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

	async function refreshRepository(name, mode) {
		setNotice('', '');
		try {
			const body = name ? {repository: name} : {mode: mode || 'changed'};
			const result = await api('/api/refresh', {method: 'POST', body: body});
			acceptQueuedJob(result);
			const message = name
				? 'Refresh queued for ' + name + '.'
				: body.mode === 'all'
					? 'Full refresh queued: reloading repositories and rescanning all repositories.'
					: 'Changed-repository check queued.';
			setNotice(message, 'ok');
		} catch (error) {
			setNotice(error instanceof Error ? error.message : String(error), 'error');
		}
	}

	async function cancelJob(id) {
		try {
			const result = await api('/api/jobs/' + encodeURIComponent(id) + '/cancel', {method: 'POST', body: {}});
			acceptQueuedJob(result);
		} catch (error) {
			setNotice(error instanceof Error ? error.message : String(error), 'error');
		}
	}

	async function retryJob(id) {
		try {
			const result = await api('/api/jobs/' + encodeURIComponent(id) + '/retry', {method: 'POST', body: {}});
			acceptQueuedJob(result);
			setNotice('Operation queued again.', 'ok');
		} catch (error) {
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
			if (refreshToggle) {
				refreshToggle.focus();
			}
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
	document.querySelector('#copy-ai-prompt').addEventListener('click', () => {
		const payload = selectedPayloads();
		if (payload.length) {
			void copyText(dashboardPrompt(payload));
		}
	});
	document.querySelector('#copy-cli-commands').addEventListener('click', () => {
		const command = dashboardCommands(selectedPayloads());
		if (command) {
			void copyText(command);
		}
	});
	selectCompatible.addEventListener('click', () => {
		selectCompatibleInView();
		syncSelection();
	});
	selectAll.addEventListener('change', () => {
		setVisibleFindingsSelection(selectAll.checked);
		syncSelection();
	});
	selectFleet.addEventListener('click', () => {
		selectWholeFleet();
		syncSelection();
	});
	searchInput.addEventListener('input', handleFiltersChanged);
	showInactiveInput.addEventListener('change', () => {
		showInactive = showInactiveInput.checked;
		persistShowInactivePreference(showInactive);
		handleFiltersChanged();
	});
	statusFilter.addEventListener('change', handleFiltersChanged);
	gitStatusFilter.addEventListener('change', handleFiltersChanged);
	overviewEl.addEventListener('click', (event) => {
		const target = event.target instanceof Element ? event.target.closest('button[data-metric]') : null;
		if (target && target.dataset.metric) {
			applyMetricFilter(target.dataset.metric);
		}
	});
	clearFiltersButton.addEventListener('click', () => {
		searchInput.value = '';
		statusFilter.value = 'all';
		if (gitStatusFilter) {
			gitStatusFilter.value = 'all';
		}
		handleFiltersChanged();
		searchInput.focus();
	});
	columnPicker.addEventListener('change', (event) => {
		const target = event.target;
		if (!target || !target.dataset || !target.dataset.column) {
			return;
		}
		if (target.checked) {
			hiddenColumns.delete(target.dataset.column);
		} else {
			hiddenColumns.add(target.dataset.column);
		}
		persistHiddenColumnsPreference();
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
	function handleRepositoryChange(event) {
		const target = event.target;
		if (!(target instanceof HTMLInputElement) || !state) {
			return;
		}
		if (target.classList.contains('update-select')) {
			const repo = repoByName(target.dataset.repository);
			const finding = findingFor(target.dataset.repository, target.dataset.id);
			if (!repo || !finding || !gitReady(repo)) {
				return;
			}
			setFindingsSelection(repo, [finding], target.checked);
			syncSelection();
		} else if (target.classList.contains('repo-select')) {
			const repo = repoByName(target.dataset.repository);
			if (repo && gitReady(repo)) {
				setFindingsSelection(repo, selectableFindings(repo), target.checked);
				syncSelection();
			}
		} else if (target.classList.contains('show-linked-toggle')) {
			showLinked = target.checked;
			if (drawerRepositoryName !== null) {
				const repo = repoByName(drawerRepositoryName);
				if (repo) {
					renderRepositoryDetails(repo);
					const toggle = drawerBody.querySelector('.show-linked-toggle');
					if (toggle && typeof toggle.focus === 'function') {
						toggle.focus();
					}
				}
			}
		}
	}
	function handleRepositoryClick(event) {
		const element = event.target instanceof Element ? event.target : null;
		if (!element || !state) {
			return;
		}
		const target = element.closest('button[data-action]');
		if (!target) {
			const row = element.closest('tr.repository-row, tr.project-row');
			if (row && !element.closest('input, label, a, select')) {
				openRepositoryDetails(row.dataset.repository, element);
			}
			return;
		}
		const action = target.dataset.action;
		const repoName = target.dataset.repository;
		if (action === 'sort' && target.dataset.sort) {
			setSort(target.dataset.sort);
			return;
		}
		if ((action === 'cancel-job' || action === 'retry-job') && target.dataset.job) {
			if (action === 'cancel-job') {
				void cancelJob(target.dataset.job);
			} else {
				void retryJob(target.dataset.job);
			}
			return;
		}
		if (action === 'details' && repoName) {
			openRepositoryDetails(repoName, target);
		} else if (action === 'toggle-projects' && repoName) {
			const repo = repoByName(repoName);
			if (repo) {
				projectExpansion.set(repoName, !projectsExpanded(repo));
				renderRepositories();
				for (const toggle of repositoriesEl.querySelectorAll('.project-toggle')) {
					if (toggle.dataset.repository === repoName && typeof toggle.focus === 'function') {
						toggle.focus();
						break;
					}
				}
			}
		} else if (action === 'refresh' && repoName) {
			void refreshRepository(repoName);
		} else if (action === 'update-repo' && repoName) {
			openUpdateConfirmation(updateSelections(repoByName(repoName)));
		} else if (action === 'exclude' && repoName && target.dataset.path) {
			openExclude(repoName, target.dataset.path);
		} else if (action === 'manage-exclusions' && repoName) {
			openManageExclusions(repoName, '');
		} else if (action === 'edit-exclude' && repoName && target.dataset.path) {
			openEditExclude(repoName, target.dataset.path);
		} else if (action === 'remove-exclude' && repoName && target.dataset.path) {
			confirmRemoveExclude(repoName, target.dataset.path);
		} else if (action === 'preview-exclusions' && repoName) {
			void previewExclusions(repoName);
		} else if (action === 'update-one' && repoName && target.dataset.id && target.dataset.target) {
			openUpdateConfirmation([{repository: repoName, id: target.dataset.id, target: target.dataset.target, status: 'update'}]);
		} else if (action === 'changes' && repoName) {
			void showChanges(repoName);
		} else if (action === 'copy-path' && target.dataset.path) {
			void copyText(target.dataset.path);
		} else if (action === 'copy-logs' && target.dataset.job && repoName) {
			const job = state.jobs.find((candidate) => candidate.id === target.dataset.job);
			const logs = job ? repositoryOperationLogs(job, repoName) : [];
			if (logs.length > 0) {
				void copyText(logs.join('\\n'));
			}
		} else if ((action === 'copy-repo-ai' || action === 'copy-repo-cli') && repoName) {
			const repoPayload = selectedPayloads().filter((item) => item.repository === repoName);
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
	repositoriesEl.addEventListener('change', handleRepositoryChange);
	drawerBody.addEventListener('change', handleRepositoryChange);
	repositoriesEl.addEventListener('click', handleRepositoryClick);
	drawerBody.addEventListener('click', handleRepositoryClick);
	modalBody.addEventListener('click', handleRepositoryClick);
	operationProgressEl.addEventListener('click', (event) => {
		const target = event.target instanceof Element ? event.target.closest('button[data-action="cancel-job"]') : null;
		if (target && target.dataset.job) {
			void cancelJob(target.dataset.job);
		}
	});
	setInterval(() => {
		const now = Date.now();
		for (const element of document.querySelectorAll('.elapsed[data-started]')) {
			element.textContent = formatElapsed(now - Number(element.dataset.started));
		}
		for (const element of document.querySelectorAll('.eta[data-started]')) {
			const elapsed = now - Number(element.dataset.started);
			element.textContent = formatEta(elapsed, Number(element.dataset.completed), Number(element.dataset.total));
		}
	}, 1000);

	function connect() {
		const source = new EventSource('/api/events?token=' + encodeURIComponent(token));
		source.addEventListener('open', () => {
			connectionEl.textContent = 'Live connection active';
			connectionEl.className = 'connection';
		});
		source.addEventListener('snapshot', (event) => {
			try {
				applyState(JSON.parse(event.data));
			} catch (error) {
				setNotice('Could not read dashboard update: ' + String(error), 'error');
			}
		});
		source.onerror = () => {
			connectionEl.textContent = 'Connection interrupted; reconnecting…';
			connectionEl.className = 'connection offline';
		};
	}

	async function start() {
		if (embedded) {
			applyState(embedded.state);
			return;
		}
		try {
			applyState(await api('/api/state'));
			connect();
		} catch (error) {
			connectionEl.textContent = 'Dashboard unavailable';
			connectionEl.className = 'connection offline';
			setNotice(error instanceof Error ? error.message : String(error), 'error');
		}
	}
	void start();
})();
</script>`;
}
