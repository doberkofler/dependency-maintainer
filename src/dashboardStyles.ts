/** Shared design tokens and component styles for the live console and static reports. */
export const dashboardStyles = `:root {
	color-scheme: light dark;
	--bg: #f3f5f9;
	--surface: #ffffff;
	--surface-2: #f8fafc;
	--surface-hover: #f1f5f9;
	--ink: #0f172a;
	--ink-2: #334155;
	--muted: #64748b;
	--line: #e2e8f0;
	--line-strong: #cbd5e1;
	--accent: #2563eb;
	--accent-hover: #1d4ed8;
	--accent-soft: #eff6ff;
	--accent-ink: #ffffff;
	--good: #15803d;
	--good-soft: #ecfdf3;
	--warn: #b45309;
	--warn-soft: #fffbeb;
	--bad: #dc2626;
	--bad-soft: #fef2f2;
	--code: #f1f5f9;
	--shadow: 0 1px 2px rgba(15, 23, 42, .04), 0 10px 30px rgba(15, 23, 42, .05);
	--shadow-sm: 0 1px 2px rgba(15, 23, 42, .04);
	--backdrop: rgba(15, 23, 42, .45);
}
@media (prefers-color-scheme: dark) {
	:root {
		--bg: #0b1017;
		--surface: #121923;
		--surface-2: #17202c;
		--surface-hover: #1c2735;
		--ink: #e6edf5;
		--ink-2: #cbd5e1;
		--muted: #8b98ab;
		--line: #253040;
		--line-strong: #364457;
		--accent: #5b9cf6;
		--accent-hover: #7ab0f8;
		--accent-soft: rgba(91, 156, 246, .13);
		--accent-ink: #08111f;
		--good: #4ade80;
		--good-soft: rgba(74, 222, 128, .12);
		--warn: #fbbf24;
		--warn-soft: rgba(251, 191, 36, .12);
		--bad: #fb7185;
		--bad-soft: rgba(251, 113, 133, .12);
		--code: #1a2330;
		--shadow: 0 1px 2px rgba(0, 0, 0, .24), 0 12px 34px rgba(0, 0, 0, .2);
		--shadow-sm: 0 1px 2px rgba(0, 0, 0, .2);
		--backdrop: rgba(2, 6, 23, .7);
	}
}
* { box-sizing: border-box; }
body {
	margin: 0;
	padding: 14px 24px 48px;
	background: radial-gradient(900px 360px at 50% -160px, var(--accent-soft), transparent 70%), var(--bg);
	color: var(--ink);
	font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
	font-size: 14px;
	line-height: 1.5;
	-webkit-font-smoothing: antialiased;
}
main { max-width: 1360px; margin: 0 auto; }
h1 { margin: 0; font-size: 1.25rem; font-weight: 750; line-height: 1.15; letter-spacing: -.03em; }
h2 { margin: 0; font-size: 1.05rem; font-weight: 700; line-height: 1.3; letter-spacing: -.015em; }
h3 { margin: 0; font-size: 1rem; font-weight: 650; }
h4 { margin: 0; font-size: .92rem; font-weight: 650; }
.topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; margin-bottom: 8px; }
.brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
.brand-mark { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: 9px; background: linear-gradient(135deg, var(--accent), #7c3aed); color: #ffffff; box-shadow: 0 5px 14px rgba(37, 99, 235, .2); }
.brand-copy { min-width: 0; }
.page-status { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; margin-top: 1px; }
.page-meta, .muted { color: var(--muted); font-size: .8rem; }
.page-meta { margin: 0; overflow-wrap: anywhere; }
.fleet-details { position: relative; min-width: 0; }
.fleet-details-summary { display: inline-flex; align-items: center; gap: 4px; color: var(--muted); font-size: .78rem; cursor: pointer; list-style: none; }
.fleet-details-summary::-webkit-details-marker { display: none; }
.fleet-details-owner { max-width: 26ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fleet-details-caret { font-size: .64rem; transition: transform .12s; }
.fleet-details[open] .fleet-details-caret { transform: rotate(180deg); }
.fleet-details-panel { position: absolute; top: calc(100% + 6px); left: 0; z-index: 35; width: min(520px, calc(100vw - 32px)); padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); box-shadow: var(--shadow); }
.fleet-details-list { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 12px; margin: 0; font-size: .78rem; }
.fleet-details-list dt { color: var(--muted); font-weight: 600; }
.fleet-details-list dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.connection { display: inline-flex; align-items: center; gap: 6px; margin: 0; color: var(--muted); font-size: .76rem; white-space: nowrap; }
.connection::before { content: ''; flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--good); box-shadow: 0 0 0 3px var(--good-soft); }
.connection.connecting::before { background: var(--muted); box-shadow: 0 0 0 3px var(--surface-2); }
.connection.offline { color: var(--warn); }
.connection.offline::before { background: var(--warn); box-shadow: 0 0 0 3px var(--warn-soft); }
.top-actions, .selection-actions, .repo-actions, .row-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.top-actions button { padding: 6px 10px; font-size: .78rem; }
.refresh-group { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
.refresh-help { max-width: 390px; color: var(--muted); font-size: .67rem; line-height: 1.2; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 7px 11px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface); color: var(--ink); font: inherit; font-size: .8rem; font-weight: 550; line-height: 1.2; white-space: nowrap; cursor: pointer; box-shadow: var(--shadow-sm); transition: background .15s, border-color .15s, color .15s, box-shadow .15s, opacity .15s; }
button:hover:not(:disabled) { background: var(--surface-hover); }
button.primary { border-color: var(--accent); background: var(--accent); color: var(--accent-ink); font-weight: 650; box-shadow: 0 4px 12px rgba(37, 99, 235, .18); }
button.primary:hover:not(:disabled) { border-color: var(--accent-hover); background: var(--accent-hover); }
button.danger { color: var(--bad); }
button.danger:hover:not(:disabled) { border-color: var(--bad); background: var(--bad-soft); }
button:disabled { opacity: .45; cursor: not-allowed; box-shadow: none; }
button:focus-visible, input:focus-visible, select:focus-visible, a:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.overview { display: grid; grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); gap: 1px; margin: 0 0 8px; border: 1px solid var(--line); border-radius: 10px; background: var(--line); box-shadow: var(--shadow); overflow: hidden; }
.metric { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; min-width: 0; padding: 6px 10px 7px; border: 0; border-radius: 0; background: var(--surface); color: var(--ink); font: inherit; text-align: left; cursor: pointer; box-shadow: none; transition: background .15s; }
.metric:hover:not(:disabled) { background: var(--surface-hover); }
.metric[aria-pressed="true"] { background: var(--accent-soft); }
.metric:disabled { opacity: .55; cursor: default; }
.metric-label { color: var(--muted); font-size: .67rem; font-weight: 650; line-height: 1.25; letter-spacing: .055em; text-transform: uppercase; }
.metric-count { color: var(--ink); font-size: 1.15rem; font-weight: 750; line-height: 1.1; letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
.toolbar-slot { margin: 0; }
.toolbar { position: relative; z-index: 10; margin: 0; padding: 10px 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); box-shadow: var(--shadow); }
body.has-selection { padding-bottom: 96px; }
body.has-selection .toolbar { position: fixed; left: 50%; bottom: 14px; width: min(1320px, calc(100vw - 24px)); transform: translateX(-50%); z-index: 20; box-shadow: 0 14px 40px rgba(0, 0, 0, .28), var(--shadow); }
.selection-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; }
.selection-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; }
.selection-summary label, .toggle-label { display: inline-flex; align-items: center; gap: 7px; color: var(--ink); font-size: .82rem; cursor: pointer; }
.selection-summary label { font-weight: 600; }
#selection-count { display: inline-flex; align-items: center; min-height: 24px; padding: 2px 9px; border-radius: 999px; background: var(--surface-2); color: var(--muted); font-size: .75rem; font-weight: 550; white-space: nowrap; }
.selection-actions { margin-left: auto; }
.action-divider { width: 1px; height: 24px; margin: 0 2px; background: var(--line); }
.selection-details { position: relative; min-width: 0; color: var(--muted); font-size: .77rem; }
.selection-details summary { cursor: pointer; color: var(--warn); font-weight: 650; list-style: none; white-space: nowrap; }
.selection-details summary::-webkit-details-marker { display: none; }
.selection-details summary::after { content: ' ▾'; }
.selection-details[open] summary::after { content: ' ▴'; }
.selection-hint { position: absolute; bottom: calc(100% + 12px); left: 0; z-index: 22; width: min(540px, calc(100vw - 36px)); margin: 0; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--ink-2); box-shadow: var(--shadow); font-size: .78rem; line-height: 1.45; }
.selection-hint:empty { display: none; }
.filters { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 5px 8px; margin: 0 0 6px; padding: 6px 9px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); box-shadow: var(--shadow-sm); }
.result-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 0 0 6px; color: var(--muted); font-size: .78rem; }
.result-bar > .select-all-control { display: inline-flex; align-items: center; gap: 6px; color: var(--ink); font-weight: 600; cursor: pointer; }
#repository-result-count { margin-right: auto; }
.result-bar button { padding: 4px 8px; font-size: .75rem; }
.column-picker { position: relative; }
.column-picker > summary { display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface); color: var(--ink); font-size: .75rem; font-weight: 550; line-height: 1.2; cursor: pointer; box-shadow: var(--shadow-sm); list-style: none; }
.column-picker > summary::-webkit-details-marker { display: none; }
.column-picker > summary::after { content: ' ▾'; color: var(--muted); }
.column-picker[open] > summary::after { content: ' ▴'; }
.column-menu { position: absolute; top: calc(100% + 6px); right: 0; z-index: 25; display: grid; gap: 4px; min-width: 160px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--ink); box-shadow: var(--shadow); font-size: .78rem; }
.column-menu label { display: flex; align-items: center; gap: 7px; padding: 3px 0; cursor: pointer; }
.search-field { position: relative; flex: 1 1 320px; min-width: 220px; }
.search-icon { position: absolute; left: 11px; top: 50%; transform: translateY(-50%); color: var(--muted); pointer-events: none; }
.search-field input { width: 100%; height: 32px; padding: 0 12px 0 35px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--bg); color: var(--ink); font: inherit; font-size: .82rem; }
.search-field input::placeholder { color: var(--muted); opacity: .8; }
.filter-field { position: relative; display: flex; flex-direction: column; gap: 2px; color: var(--muted); font-size: .64rem; font-weight: 650; letter-spacing: .055em; text-transform: uppercase; }
.filter-field::after { content: ''; position: absolute; right: 13px; bottom: 12px; width: 6px; height: 6px; border-right: 1.5px solid var(--muted); border-bottom: 1.5px solid var(--muted); transform: rotate(45deg); pointer-events: none; }
.filter-field select { height: 32px; min-width: 170px; padding: 0 34px 0 12px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--bg); color: var(--ink); font: inherit; font-size: .82rem; font-weight: 400; line-height: 1.2; letter-spacing: normal; text-transform: none; cursor: pointer; appearance: none; -webkit-appearance: none; }
.filter-field select:hover { border-color: var(--accent); }
.toggle-label { align-self: flex-end; height: 32px; padding: 0 6px; white-space: nowrap; }
.linked-toggle { align-self: flex-start; height: auto; margin: 10px 0 0; padding: 0; }
.notice { margin: 0; font-size: .82rem; }
.notice:empty { display: none; }
.notice.error, .notice.ok { margin-bottom: 12px; padding: 9px 12px; border: 1px solid var(--line); border-left-width: 3px; border-radius: 8px; }
.notice.error { border-left-color: var(--bad); background: var(--bad-soft); color: var(--bad); }
.notice.ok { border-left-color: var(--good); background: var(--good-soft); color: var(--good); }
.operation-progress { margin: 0 0 12px; padding: 8px 12px; border: 1px solid var(--line); border-left: 3px solid var(--accent); border-radius: 10px; background: var(--surface); box-shadow: var(--shadow-sm); }
.operation-row { margin: 0; }
.operation-row + .operation-row { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--line); }
.operation-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
.operation-title { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
.operation-title strong { font-size: .84rem; font-weight: 650; }
.operation-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; color: var(--muted); font-size: .73rem; font-variant-numeric: tabular-nums; }
.operation-meta .muted { font-size: inherit; }
.operation-head button { margin-left: auto; padding: 4px 8px; font-size: .73rem; }
.operation-row progress { flex: 1 1 140px; width: auto; max-width: 320px; height: 6px; margin: 0; }
.operation-row p { margin: 0; color: var(--muted); font-size: .76rem; }
.operation-details { margin-top: 6px; color: var(--muted); font-size: .74rem; }
.operation-details summary { width: max-content; cursor: pointer; }
.operation-output { max-height: 11.5em; overflow: auto; margin: 6px 0 0; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--code); color: var(--ink-2); font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: .72rem; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
progress { appearance: none; -webkit-appearance: none; border: 0; border-radius: 999px; background: var(--line); overflow: hidden; accent-color: var(--accent); }
progress::-webkit-progress-bar { background: var(--line); }
progress::-webkit-progress-value { border-radius: 999px; background: linear-gradient(90deg, var(--accent), #8b5cf6); }
progress::-moz-progress-bar { border-radius: 999px; background: var(--accent); }
.repository-operation { margin: 0 0 14px; padding: 11px 13px; border: 1px solid var(--line); border-left: 3px solid var(--accent); border-radius: 10px; background: var(--surface); box-shadow: var(--shadow-sm); font-size: .8rem; }
.repository-operation.operation-succeeded { border-left-color: var(--good); }
.repository-operation.operation-failed { border-left-color: var(--bad); }
.repository-operation.operation-cancelled { border-left-color: var(--warn); }
.repo-operation-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.repo-operation-head strong { font-size: .86rem; font-weight: 650; }
.repo-operation-actions { margin-left: auto; }
.repo-operation-actions button { padding: 4px 9px; font-size: .74rem; }
.operation-log-toolbar { display: flex; justify-content: flex-end; margin: 8px 0 6px; }
.operation-log-toolbar button { padding: 4px 9px; font-size: .74rem; }
.operation-log-toolbar + pre { margin-top: 0; }
.repository-operation progress { width: 100%; height: 6px; margin: 9px 0 0; }
.repo-operation-message { margin: 6px 0 0; color: var(--ink-2); }
.repo-operation-failures { margin: 7px 0 0; padding-left: 18px; color: var(--bad); }
.repo-operation-failures li { margin: 3px 0; }
.repo-operation-changed { margin: 7px 0 0; color: var(--muted); font-size: .77rem; }
.repo-blockers, .repo-ready { margin: 12px 0 2px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 9px; font-size: .79rem; }
.repo-blockers { border-left: 3px solid var(--warn); background: var(--warn-soft); color: var(--warn); }
.repo-ready { border-left: 3px solid var(--good); background: var(--good-soft); color: var(--good); }
.repo-blockers strong { display: block; margin-bottom: 2px; font-weight: 650; }
.repo-blockers ul { margin: 4px 0 0; padding-left: 20px; }
.verification { margin-top: 4px; color: var(--muted); font-size: .76rem; }
.verification.warn { color: var(--warn); }
.row-blocker { margin: 4px 0 0; color: var(--warn); font-size: .75rem; }
.exclude-rules { margin-top: 8px; color: var(--muted); font-size: .77rem; }
.repositories-section { margin-top: 0; }
.repo-table-scroll { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); box-shadow: var(--shadow); }
.repo-table-scroll.scrollable { overflow-x: auto; }
.repo-table-scroll.scrollable thead th { position: static; box-shadow: none; }
.repo-table { width: 100%; min-width: 1080px; border-collapse: separate; border-spacing: 0; font-size: .78rem; }
.repo-table th, .repo-table td { padding: 5px 8px; text-align: left; vertical-align: middle; border-top: 1px solid var(--line); white-space: nowrap; }
.repo-table thead th { position: sticky; top: 0; z-index: 6; background: var(--surface-2); color: var(--muted); font-size: .67rem; font-weight: 650; letter-spacing: .055em; text-transform: uppercase; box-shadow: inset 0 -1px 0 var(--line); }
.repo-table thead th:first-child { border-radius: 11px 0 0 0; }
.repo-table thead th:last-child { border-radius: 0 11px 0 0; }
.sort-button { display: inline-flex; align-items: center; padding: 0; border: 0; border-radius: 3px; background: none; color: inherit; font: inherit; font-size: inherit; font-weight: inherit; letter-spacing: inherit; text-transform: inherit; box-shadow: none; }
.sort-button:hover:not(:disabled) { background: none; color: var(--ink); }
.sort-indicator { margin-left: 3px; color: var(--accent); font-size: .8em; }
.repo-table.hide-release .col-release, .repo-table.hide-branch .col-branch, .repo-table.hide-git .col-git, .repo-table.hide-ci .col-ci, .repo-table.hide-workingCopy .col-working-copy { display: none; }
.repo-table tbody tr:first-child th, .repo-table tbody tr:first-child td { border-top: 0; }
.repository-row { cursor: pointer; transition: background .12s; }
.repository-row:hover, .repository-row:focus-within { background: var(--surface-2); }
.project-row { background: var(--surface-2); cursor: pointer; transition: background .12s; }
.project-row:hover, .project-row:focus-within { background: var(--surface-hover); }
.project-row .project-cell { padding-left: 30px; font-size: .78rem; }
.project-row .project-cell::before { content: '↳'; margin-right: 6px; color: var(--muted); }
.project-row .repo-open { font-size: .78rem; font-weight: 500; color: var(--ink-2); }
.project-row .num-cell { font-weight: 500; }
.repo-cell { max-width: 340px; overflow: hidden; text-overflow: ellipsis; font-weight: 400; white-space: nowrap !important; }
.project-toggle { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; margin: 0 0 0 3px; padding: 0; border: 0; border-radius: 4px; background: none; box-shadow: none; color: var(--muted); font-size: .68rem; vertical-align: middle; }
.project-toggle:hover:not(:disabled) { background: var(--surface-hover); color: var(--ink); }
.project-toggle .chevron { display: inline-block; line-height: 1; transition: transform .12s; }
.project-toggle[aria-expanded="true"] .chevron { transform: rotate(90deg); }
.repo-open { display: inline-block; max-width: 24ch; overflow: hidden; padding: 0; border: 0; background: none; box-shadow: none; color: var(--ink); font-size: .82rem; font-weight: 650; text-align: left; text-overflow: ellipsis; white-space: nowrap; vertical-align: middle; cursor: pointer; }
.repo-open:hover:not(:disabled) { background: none; color: var(--accent); text-decoration: underline; }
.repo-tags { display: inline-flex; flex-wrap: nowrap; align-items: center; gap: 4px; margin-left: 5px; vertical-align: middle; }
.tag { display: inline-flex; padding: 0 4px; border: 1px solid var(--line); border-radius: 4px; color: var(--muted); font-size: .62rem; font-weight: 500; letter-spacing: .02em; }
.repo-lock { display: inline-flex; align-items: center; color: var(--muted); vertical-align: middle; }
.repo-status-cell { display: inline-flex; flex-wrap: nowrap; align-items: center; gap: 5px; }
.repo-table .num-cell { width: 74px; text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; color: var(--ink-2); }
.repo-table thead .num-cell { color: var(--muted); font-weight: 650; }
.repo-table .attention-cell { width: auto; }
.attention-review { color: var(--warn); }
.attention-problem { color: var(--bad); }
.attention-sep { color: var(--muted); }
.release-cell { font-variant-numeric: tabular-nums; }
.release-cell > a { display: inline-block; max-width: 20ch; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; white-space: nowrap; }
.release-cell a { color: var(--ink-2); text-decoration: none; }
.release-cell a:hover { color: var(--accent); text-decoration: underline; }
.release-commits { margin-left: 4px; color: var(--muted); font-size: .74rem; font-weight: 550; }
.wc-badge { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; background: var(--surface-2); color: var(--muted); font-size: .7rem; font-weight: 600; }
.wc-managed { color: var(--accent); background: var(--accent-soft); }
.wc-discovered { color: var(--good); background: var(--good-soft); }
.wc-missing { color: var(--bad); background: var(--bad-soft); }
.repo-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.repo-counts { color: var(--muted); font-size: .77rem; }
.repo-meta { color: var(--muted); font-size: .76rem; }
.repo-path { margin: 0 0 12px; }
.repo-url { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 0 0 6px; }
.repo-url a { font-weight: 600; overflow-wrap: anywhere; }
.repo-url .copy-path { color: var(--muted); font-size: .78rem; text-decoration: underline; }
.copy-path { max-width: 100%; justify-content: flex-start; padding: 0; border: 0; background: none; color: inherit; text-align: left; white-space: normal; cursor: copy; box-shadow: none; }
.copy-path:hover:not(:disabled) { background: none; }
.copy-path:hover code { color: var(--accent); text-decoration: underline; }
.copyable { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; min-width: 0; vertical-align: middle; }
.copyable > code, .copyable > span:first-child { min-width: 0; }
.copyable-url a { display: inline-flex; align-items: center; gap: 3px; min-width: 0; overflow-wrap: anywhere; }
.external-link-icon { flex: none; opacity: .6; }
.copy-control, .copy-button { flex: none; cursor: pointer; }
.copy-control { padding: 3px; border: 0; border-radius: 5px; background: none; color: var(--muted); opacity: .62; box-shadow: none; transition: opacity .15s, background .15s, color .15s; }
.copy-control:hover:not(:disabled), .copy-control:focus-visible { opacity: 1; background: var(--surface-hover); color: var(--accent); }
.copy-control .copy-check, .copy-button .copy-check { display: none; }
.copy-control.copied, .copy-button.copied { color: var(--good); opacity: 1; }
.copy-control.copied .copy-icon, .copy-button.copied .copy-icon { display: none; }
.copy-control.copied .copy-check, .copy-button.copied .copy-check { display: inline-flex; }
.copy-control.copy-failed, .copy-button.copy-failed { color: var(--bad); opacity: 1; }
.copy-button { display: inline-flex; align-items: center; justify-content: center; gap: 5px; }
.copy-button .copy-icon, .copy-button .copy-check { flex: none; }
.copy-feedback { font-size: .72rem; }
.copy-feedback.copy-error { display: inline; color: var(--bad); }
.copyable-multiline { align-items: flex-start; white-space: pre-wrap; overflow-wrap: anywhere; }
.problem-copy { display: inline-flex; align-items: center; gap: 1px; margin-left: 4px; vertical-align: middle; }
.configuration-toolbar { display: flex; justify-content: flex-end; margin: 8px 0 0; }
.failure-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.failure-message { margin-top: 4px; color: var(--ink-2); overflow-wrap: anywhere; }
.failure-command { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 3px 10px; margin: 6px 0 0; font-size: .75rem; }
.failure-command dt { color: var(--muted); }
.failure-command dd { margin: 0; }
.failure-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; }
.failure-actions button { padding: 4px 8px; font-size: .74rem; }
.failure-recovery { margin: 8px 0 0; color: var(--warn); font-size: .75rem; }
.failure-files { margin: 6px 0 0; padding-left: 18px; }
.prompt-preview { width: 100%; min-height: 320px; margin-top: 4px; padding: 10px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--bg); color: var(--ink); font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: .74rem; line-height: 1.45; resize: vertical; }
@media (hover: none) {
	.copy-control { opacity: .85; }
}
.repo-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 9px 14px; }
.repo-links { display: flex; flex-wrap: wrap; align-items: center; gap: 7px 12px; color: var(--muted); font-size: .78rem; }
.repo-links .muted { font-size: inherit; }
.repo-links a { font-weight: 600; }
.repo-actions { justify-content: flex-end; gap: 6px; }
.repository-detail { display: flex; flex-direction: column; }
.repo-detail-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.repository-detail > .repo-meta { margin: 6px 0 4px; }
.repository-detail > .repo-toolbar { padding-bottom: 2px; }
.status { display: inline-flex; align-items: center; justify-content: center; padding: 2px 9px; border-radius: 999px; background: var(--surface-2); color: var(--muted); font-size: .7rem; font-weight: 650; line-height: 1.45; white-space: nowrap; }
.status-updates, .status-review, .status-git-blocked { color: var(--warn); background: var(--warn-soft); }
.git-status { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: .68rem; font-weight: 650; white-space: nowrap; }
.git-status-clean { color: var(--good); background: var(--good-soft); }
.git-status-warn { color: var(--warn); background: var(--warn-soft); }
.git-status-blocked { color: var(--bad); background: var(--bad-soft); }
.repo-meta .git-warning { color: var(--warn); }
.status-pending, .status-queued, .status-running { color: var(--accent); background: var(--accent-soft); }
.status-clean, .status-succeeded { color: var(--good); background: var(--good-soft); }
.status-error, .status-failed { color: var(--bad); background: var(--bad-soft); }
a { color: var(--accent); text-decoration: none; font-weight: 550; }
a:hover { text-decoration: underline; }
code { padding: 1px 5px; border-radius: 5px; background: var(--code); color: var(--ink-2); font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: .78em; overflow-wrap: anywhere; }
.project { margin-top: 14px; }
.project-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 7px; }
.project-meta { margin-bottom: 7px; }
.table-scroll { overflow-x: auto; border: 1px solid var(--line); border-radius: 10px; }
table { width: 100%; border-collapse: collapse; font-size: .82rem; }
th, td { padding: 9px 10px; text-align: left; vertical-align: top; border-top: 1px solid var(--line); }
thead th { background: var(--surface-2); color: var(--muted); font-size: .69rem; font-weight: 650; letter-spacing: .045em; text-transform: uppercase; }
tbody tr:first-child th, tbody tr:first-child td { border-top: 0; }
tbody tr:hover { background: var(--surface-2); }
.select-cell { width: 34px; }
.package-cell { min-width: 190px; font-weight: 600; }
.package-cell small { display: block; margin-top: 2px; color: var(--muted); font-size: .72rem; font-weight: 400; }
.versions-cell { min-width: 150px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.version { font-variant-numeric: tabular-nums; }
.candidate { display: block; color: var(--muted); font-size: .72rem; }
.action-cell { min-width: 280px; }
.action { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; background: var(--surface-2); color: var(--muted); font-size: .69rem; font-weight: 700; letter-spacing: .02em; }
.action-update { color: var(--good); background: var(--good-soft); }
.action-manual { color: var(--warn); background: var(--warn-soft); }
.action-blocked, .action-deferred, .action-acknowledged { color: var(--muted); background: var(--code); }
.reason { margin: 5px 0 0; color: var(--muted); font-size: .77rem; }
.row-actions { gap: 5px; margin-top: 8px; }
.row-actions button { padding: 5px 8px; font-size: .75rem; }
.technical { margin-top: 7px; color: var(--muted); font-size: .77rem; }
.technical summary { cursor: pointer; user-select: none; }
.technical summary:hover { color: var(--ink-2); }
.technical dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 12px; margin: 8px 0 2px; padding: 10px 12px; border-radius: 8px; background: var(--surface-2); }
.technical dt { color: var(--muted); }
.technical dd { margin: 0; overflow-wrap: anywhere; }
.problems { margin-top: 14px; padding: 12px 14px; border: 1px solid var(--line); border-left: 3px solid var(--bad); border-radius: 10px; background: var(--bad-soft); color: var(--ink); }
.problems h4 { margin-bottom: 4px; color: var(--bad); }
.problems > p { margin: 0 0 8px; }
.problem-heading { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px; }
.problem-heading p { margin: 2px 0 0; }
.diagnostic-suggestion { margin: 3px 0 0; color: var(--muted); font-size: .75rem; }
.repo-summary-metrics { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; margin: 12px 0 4px; }
.repo-summary-metrics span { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface); }
.repo-summary-metrics strong { font-size: 1.15rem; line-height: 1.1; font-variant-numeric: tabular-nums; }
.repo-summary-metrics small { color: var(--muted); font-size: .68rem; font-weight: 650; letter-spacing: .04em; text-transform: uppercase; }
.exclude-rules { margin-top: 12px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); font-size: .79rem; }
.exclude-rules ul { margin: 8px 0 4px; padding-left: 20px; }
.exclude-rules li { margin: 5px 0; }
.scope-badge { display: inline-flex; padding: 1px 6px; border-radius: 999px; background: var(--surface-2); color: var(--muted); font-size: .66rem; font-weight: 650; }
.discovery-notes { margin-top: 10px; }
.exclusion-list { display: grid; gap: 8px; margin: 10px 0; }
.exclusion-option { display: flex; align-items: flex-start; gap: 8px; padding: 9px 10px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface-2); font-size: .8rem; }
.exclusion-option input { margin-top: 2px; }
.exclusion-option small { display: block; color: var(--muted); }
.exclusion-preview { margin: 10px 0; padding: 10px 12px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface-2); font-size: .8rem; }
.exclusion-preview dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 12px; margin: 6px 0 0; }
.exclusion-preview dt { color: var(--muted); }
.exclusion-preview dd { margin: 0; }
.exclusion-rule-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 5px 0; }
.exclusion-rule-row code { flex: 1 1 auto; }
.modal textarea { width: 100%; min-height: 74px; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--bg); color: var(--ink); font: inherit; font-size: .82rem; }
.modal textarea.prompt-preview { min-height: 320px; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: .74rem; line-height: 1.45; }
.problems details { margin: 8px 0 0; color: var(--ink); }
.problems ul, .technical ul, .defer-rules ul { margin: 6px 0; padding-left: 20px; }
.problem-group summary { cursor: pointer; color: var(--bad); }
.problem-group li { margin: 4px 0; }
.problem-group button { margin-left: 6px; }
.defer-rules { margin-top: 10px; padding: 10px 12px; border: 1px dashed var(--line-strong); border-radius: 9px; background: var(--surface-2); color: var(--muted); font-size: .79rem; }
.defer-rules strong { color: var(--ink-2); }
.defer-rules li { margin: 4px 0; }
.modal pre, .repository-operation pre, .problems pre { max-height: 420px; overflow: auto; margin: 10px 0 0; padding: 12px; border: 1px solid var(--line); border-radius: 9px; background: var(--code); color: var(--ink-2); font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: .75rem; line-height: 1.45; white-space: pre; }
.modal { position: fixed; inset: 0; z-index: 30; display: flex; align-items: center; justify-content: center; padding: 20px; background: var(--backdrop); backdrop-filter: blur(4px); }
.modal-card { width: min(760px, 100%); max-height: 90vh; overflow: auto; padding: 20px; border: 1px solid var(--line); border-radius: 14px; background: var(--surface); box-shadow: 0 24px 64px rgba(0, 0, 0, .35); }
.modal-header { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 12px; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.modal label { display: block; margin: 10px 0 3px; color: var(--ink-2); font-size: .82rem; font-weight: 550; }
.modal input[type='text'] { width: 100%; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--bg); color: var(--ink); font: inherit; font-size: .82rem; }
.modal-error { margin: 10px 0 0; color: var(--bad); font-size: .82rem; }
.update-preview { margin: 8px 0; padding-left: 20px; font-size: .82rem; }
input[type='checkbox'] { width: 15px; height: 15px; margin: 0; accent-color: var(--accent); cursor: pointer; }
[hidden] { display: none !important; }
.visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
body.drawer-open { overflow: hidden; }
.drawer { position: fixed; inset: 0; z-index: 25; display: flex; justify-content: flex-end; }
.drawer-backdrop { position: absolute; inset: 0; background: var(--backdrop); backdrop-filter: blur(3px); }
.drawer-panel { position: relative; display: flex; flex-direction: column; width: min(900px, 100vw); height: 100%; border-left: 1px solid var(--line); background: var(--bg); box-shadow: -24px 0 64px rgba(0, 0, 0, .3); animation: drawer-in .18s ease-out; }
@keyframes drawer-in { from { transform: translateX(24px); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
.drawer-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; padding: 18px 22px 15px; border-bottom: 1px solid var(--line); background: var(--surface); }
.drawer-eyebrow { margin: 0 0 3px; color: var(--muted); font-size: .68rem; font-weight: 650; letter-spacing: .07em; text-transform: uppercase; }
.drawer-header h2 { font-size: 1.25rem; }
.drawer-header button { padding: 5px 10px; color: var(--muted); font-size: 1.05rem; line-height: 1; box-shadow: none; }
.drawer-body { flex: 1; overflow-y: auto; padding: 18px 22px 28px; }
@media (max-width: 1200px) {
	.repo-table-scroll { overflow-x: auto; }
	.repo-table thead th { position: static; box-shadow: none; }
}
@media (max-width: 760px) {
	body { padding: 12px 12px 40px; }
	.topbar { align-items: flex-start; }
	.top-actions { width: 100%; }
	.top-actions button { flex: 1; }
	.refresh-group { flex: 1 1 100%; align-items: stretch; }
	.refresh-help { max-width: none; flex-basis: 100%; white-space: normal; }
	body.has-selection { padding-bottom: 156px; }
	.toolbar-slot { min-height: 0; }
	.toolbar { padding: 10px; }
	body.has-selection .toolbar { bottom: 8px; width: calc(100vw - 16px); padding: 9px 10px; }
	.selection-details { order: 4; max-width: 100%; }
	.selection-actions { width: 100%; margin-left: 0; }
	.action-divider { display: none; }
	.filters { align-items: stretch; }
	.search-field { flex-basis: 100%; }
	.filter-field { flex: 1 1 140px; }
	.filter-field select { width: 100%; min-width: 0; }
	.toggle-label { align-self: center; height: auto; padding: 6px 0; }
	.repo-meta { flex-basis: 100%; margin-left: 0; text-align: left; }
	.operation-meta { margin-left: 0; }
	.operation-head button { margin-left: auto; }
	.drawer-header { padding: 14px 16px; }
	.drawer-body { padding: 14px 16px 24px; }
}
@media (max-width: 600px) {
	.overview { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	h1 { font-size: 1.15rem; }
	.metric { padding: 6px 8px; }
	.metric-count { font-size: 1.05rem; }
	.selection-actions button { flex: 1 1 auto; }
}
.connection.readonly::before { background: var(--muted); box-shadow: 0 0 0 3px var(--surface-2); }
.readonly-note { color: var(--muted); font-size: .78rem; }
`;
