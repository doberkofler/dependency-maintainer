import {dashboardClientScript} from './dashboardClient.js';
import {type DashboardCapabilities, escapeHtml, timestamp} from './dashboardModel.js';
import {dashboardStyles} from './dashboardStyles.js';

export type EmbeddedDashboardState = {
	readonly capabilities: DashboardCapabilities;
	readonly state: unknown;
};

export type DashboardShellOptions = {
	readonly title: string;
	readonly heading: string;
	readonly capabilities: DashboardCapabilities;
	readonly meta: string;
	readonly token?: string;
	readonly embedded?: EmbeddedDashboardState;
	readonly generatedAt?: string;
	readonly repositoriesHeading?: string;
};

function serializeEmbeddedData(embedded: EmbeddedDashboardState): string {
	return JSON.stringify(embedded)
		.replaceAll('<', '\\u003c')
		.replaceAll('>', '\\u003e')
		.replaceAll('&', '\\u0026')
		.replaceAll('\u2028', '\\u2028')
		.replaceAll('\u2029', '\\u2029');
}

function renderTopActions(capabilities: DashboardCapabilities): string {
	if (!capabilities.refreshRepositories && !capabilities.applyUpdates) {
		return '<div class="top-actions"><span class="readonly-note">Offline report · read-only · copy prompts or commands to apply changes locally</span></div>';
	}
	return `<div class="top-actions">
		<div class="refresh-split">
			<button type="button" id="refresh-changed" title="Refresh only repositories with changes since their last scan">Refresh changed</button>
			<button type="button" id="refresh-toggle" aria-label="More refresh options" aria-haspopup="menu" aria-expanded="false">▾</button>
			<div id="refresh-menu" class="refresh-menu" role="menu" hidden>
				<button type="button" id="refresh-all" role="menuitem">Refresh all</button>
				<small>Reload the repository list and rescan every repository, including remote changes and new dependency releases.</small>
			</div>
		</div>
		<button type="button" id="update-all" class="primary" disabled>Update all</button>
		<button type="button" id="update-whole-fleet" hidden disabled>Update whole fleet</button>
	</div>`;
}

function renderMetrics(capabilities: DashboardCapabilities): string {
	const buttons: string[] = [
		'<button type="button" class="metric" data-metric="all" aria-pressed="true"><span class="metric-label">Repositories</span><strong id="metric-repositories" class="metric-count">0</strong></button>',
	];
	if (capabilities.applyUpdates) {
		buttons.push(
			'<button type="button" class="metric" data-metric="ready" aria-pressed="false"><span class="metric-label">Ready to update</span><strong id="metric-ready" class="metric-count">0</strong></button>',
		);
	}
	buttons.push(
		'<button type="button" class="metric" data-metric="updates" aria-pressed="false"><span class="metric-label">Compatible updates</span><strong id="metric-updates" class="metric-count">0</strong></button>',
		'<button type="button" class="metric" data-metric="review" aria-pressed="false"><span class="metric-label">Manual review</span><strong id="metric-review" class="metric-count">0</strong></button>',
		'<button type="button" class="metric" data-metric="blocked" aria-pressed="false"><span class="metric-label">Waiting for compatibility</span><strong id="metric-blocked" class="metric-count">0</strong></button>',
		'<button type="button" class="metric" data-metric="errors" aria-pressed="false"><span class="metric-label">Scan errors</span><strong id="metric-errors" class="metric-count">0</strong></button>',
	);
	if (capabilities.inspectChanges) {
		buttons.push(
			'<button type="button" class="metric" data-metric="git" aria-pressed="false"><span class="metric-label">Git blocked</span><strong id="metric-git-blocked" class="metric-count">0</strong></button>',
		);
	}
	return `<section class="overview" aria-label="Overview">
	${buttons.join('\n\t')}
</section>`;
}

function renderSelectionToolbar(capabilities: DashboardCapabilities): string {
	return `<div class="toolbar-slot">
<section class="toolbar" aria-label="Update selection" hidden>
	<div class="selection-row">
		<div class="selection-summary">
			<span id="selection-count" role="status" aria-live="polite">0 selected</span>
		</div>
		<details id="selection-details" class="selection-details" hidden>
			<summary id="selection-summary"></summary>
			<p id="selection-hint" class="selection-hint" role="status" aria-live="polite"></p>
		</details>
		<div class="selection-actions">
			<button type="button" id="select-cli-compatible" disabled>Select CLI-compatible updates</button>
			${capabilities.applyUpdates ? '<button type="button" id="update-selected" class="primary" disabled>Update selected</button>\n\t\t\t<span class="action-divider" aria-hidden="true"></span>' : ''}
			<button type="button" id="copy-ai-prompt" disabled>Copy AI prompt</button>
			<button type="button" id="copy-cli-commands" disabled title="Copies update --apply commands that update dependencies, commit, and push">Copy CLI commands (--apply: update, commit &amp; push)</button>
		</div>
	</div>
</section>
</div>`;
}

function renderFilters(capabilities: DashboardCapabilities): string {
	if (!capabilities.filterRepositories) {
		return '';
	}
	const statusOptions = [
		'<option value="all">All repositories</option>',
		...(capabilities.applyUpdates ? ['<option value="ready">Ready to update</option>'] : []),
		'<option value="attention">Requiring attention</option>',
		'<option value="updates">Updates available</option>',
		'<option value="review">Needs review</option>',
		'<option value="blocked">Waiting for compatibility</option>',
		'<option value="error">Scan errors</option>',
		'<option value="clean">Up to date</option>',
		'<option value="unsupported">No npm/pnpm project</option>',
		'<option value="skipped">Skipped</option>',
	];
	const gitFilter = capabilities.inspectChanges
		? `<label class="filter-field"><span>Git status</span><select id="repo-git-status">
		<option value="all">All Git states</option>
		<option value="attention">Git needs attention</option>
		<option value="untracked">Untracked files</option>
		<option value="uncommitted">Uncommitted changes</option>
		<option value="unpushed">Unpushed commits</option>
		<option value="behind">Behind upstream</option>
		<option value="diverged">Diverged</option>
		<option value="clean">Clean</option>
	</select></label>`
		: '';
	return `<section class="filters" aria-label="Repository filters">
	<label class="search-field">
		<svg class="search-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path></svg>
		<input type="search" id="repo-search" placeholder="Search repositories, projects, or packages…" aria-label="Search repositories, projects, or packages">
	</label>
	<label class="filter-field"><span>Status</span><select id="repo-status">
		${statusOptions.join('\n\t\t')}
	</select></label>
	${gitFilter}
	<label class="toggle-label"><input type="checkbox" id="show-inactive"> <span>Show skipped and unsupported repositories <span id="hidden-repository-count" class="muted"></span></span></label>
</section>`;
}

function renderResultBar(): string {
	return `<div class="result-bar">
	<label class="select-all-control"><input type="checkbox" id="select-all-updates" disabled> <span id="select-all-label">Select all</span></label>
	<span id="repository-result-count" role="status" aria-live="polite">Showing 0 of 0 repositories</span>
	<button type="button" id="clear-filters" hidden disabled>Clear filters</button>
	<button type="button" id="select-whole-fleet" hidden disabled>Select whole fleet</button>
	<details id="column-picker" class="column-picker">
		<summary>Columns</summary>
		<div class="column-menu" role="group" aria-label="Visible repository columns">
			<label><input type="checkbox" data-column="release" checked> Release</label>
			<label><input type="checkbox" data-column="branch" checked> Branch</label>
			<label><input type="checkbox" data-column="git" checked> Git status</label>
			<label><input type="checkbox" data-column="ci" checked> CI</label>
			<label><input type="checkbox" data-column="workingCopy" checked> Working copy</label>
		</div>
	</details>
</div>`;
}

/** Renders the shared console shell used by the live server and static reports. */
export function renderDashboardShell(options: DashboardShellOptions): string {
	const {capabilities} = options;
	const tokenMeta = options.token === undefined ? '' : `\n<meta name="dashboard-token" content="${escapeHtml(options.token)}">`;
	const embedded =
		options.embedded === undefined
			? ''
			: `\n<script type="application/json" id="dashboard-data">${serializeEmbeddedData(options.embedded)}</script>`;
	const progress = capabilities.observeJobs
		? '<section id="operation-progress" class="operation-progress" role="status" aria-live="polite" hidden></section>'
		: '';
	const connection = capabilities.observeJobs
		? '<p id="connection" class="connection connecting">Connecting…</p>'
		: '<p id="connection" class="connection readonly">Offline report</p>';
	const generated = options.generatedAt === undefined ? '' : ` · generated ${escapeHtml(timestamp(options.generatedAt))}`;
	const pageMeta = options.embedded === undefined ? options.meta : `${escapeHtml(options.meta)}${generated}`;
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">${tokenMeta}
<title>${escapeHtml(options.title)}</title>
<style>${dashboardStyles}</style>
</head>
<body>
<main>
<header class="topbar">
	<div class="brand">
		<span class="brand-mark" aria-hidden="true">
			<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/></svg>
		</span>
		<div class="brand-copy">
			<h1>${escapeHtml(options.heading)}</h1>
			<div class="page-status">
				<p id="page-meta" class="page-meta">${pageMeta}</p>
				${connection}
			</div>
		</div>
	</div>
	${renderTopActions(capabilities)}
</header>
${renderMetrics(capabilities)}
${renderSelectionToolbar(capabilities)}
${renderFilters(capabilities)}
${renderResultBar()}
${progress}
<div id="notice" class="notice" role="status" aria-live="polite"></div>
<section class="repositories-section" aria-labelledby="repositories-title">
	<div class="section-heading"><h2 id="repositories-title">${escapeHtml(options.repositoriesHeading ?? 'Repositories')}</h2></div>
	<div id="repositories" aria-label="Repositories"><p class="muted">Loading repositories…</p></div>
</section>
</main>
<div id="repository-drawer" class="drawer" hidden>
	<div id="drawer-backdrop" class="drawer-backdrop"></div>
	<aside class="drawer-panel" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
		<header class="drawer-header">
			<div><p class="drawer-eyebrow">Repository details</p><h2 id="drawer-title"></h2></div>
			<button type="button" id="drawer-close" aria-label="Close repository details">×</button>
		</header>
		<div id="drawer-body" class="drawer-body"><p class="muted">Loading repository details…</p></div>
	</aside>
</div>
<div id="modal" class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" hidden>
	<div class="modal-card">
		<div class="modal-header"><h2 id="modal-title"></h2><button type="button" id="modal-cancel">Close</button></div>
		<div id="modal-body"></div>
		<p id="modal-error" class="modal-error" role="alert" hidden></p>
		<div class="modal-actions"><button type="button" id="modal-confirm" class="primary">Confirm</button></div>
	</div>
</div>${embedded}
${dashboardClientScript()}
</body>
</html>`;
}
