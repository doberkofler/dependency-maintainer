import {dashboardCliBlockReason, dashboardCommands, dashboardPrompt} from './dashboard.js';

function escapeHtml(text: string): string {
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const styles = `:root { color-scheme: light dark; --bg: #f6f8fa; --surface: #ffffff; --ink: #1f2328; --muted: #57606a; --line: #d0d7de; --accent: #0969da; --accent-ink: #ffffff; --good: #1a7f37; --warn: #9a6700; --bad: #cf222e; --code: #eff1f3; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --surface: #161b22; --ink: #e6edf3; --muted: #8b949e; --line: #30363d; --accent: #388bfd; --accent-ink: #ffffff; --good: #3fb950; --warn: #d29922; --bad: #f85149; --code: #21262d; } }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px; background: var(--bg); color: var(--ink); font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; line-height: 1.45; }
main { max-width: 1320px; margin: 0 auto; }
h1 { margin: 0 0 4px; font-size: 1.6rem; }
h2 { margin: 0 0 10px; font-size: 1.15rem; }
h3 { margin: 0; font-size: 1rem; }
h4 { margin: 0; font-size: .95rem; }
.topbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 12px; }
.top-actions, .selection-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.page-meta, .muted { color: var(--muted); font-size: .8rem; }
button { padding: 6px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--ink); font: inherit; font-size: .82rem; cursor: pointer; }
button.primary { border-color: var(--accent); background: var(--accent); color: var(--accent-ink); font-weight: 650; }
button.danger { color: var(--bad); }
button:hover:not(:disabled) { filter: brightness(.95); }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible, input:focus-visible, select:focus-visible, a:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.overview { display: flex; flex-wrap: wrap; gap: 8px; margin: 16px 0; }
.metric { display: inline-flex; align-items: baseline; gap: 8px; padding: 7px 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); font-size: .82rem; }
.metric-label { color: var(--muted); }
.metric-count { font-size: 1.05rem; }
.toolbar { position: sticky; top: 0; z-index: 10; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 8px 14px; margin: 0 0 12px; padding: 10px 12px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
.toolbar label { display: inline-flex; align-items: center; gap: 6px; font-size: .86rem; }
#selection-count { color: var(--muted); font-size: .84rem; }
.selection-hint { grid-column: 1 / -1; margin: 0; color: var(--muted); font-size: .8rem; }
.selection-hint:empty { display: none; }
.filters { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding-top: 8px; border-top: 1px solid var(--line); }
.filters input[type='search'], .filters select { padding: 6px 9px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--ink); font: inherit; font-size: .84rem; }
.filters input[type='search'] { flex: 1 1 260px; }
.notice { min-height: 1.2em; margin: 8px 0; font-size: .86rem; }
.notice.error { color: var(--bad); }
.notice.ok { color: var(--good); }
.connection { margin: 0 0 8px; color: var(--muted); font-size: .78rem; }
.connection.offline { color: var(--warn); }
.operation-progress { grid-column: 1 / -1; padding-top: 8px; border-top: 1px solid var(--line); }
.operation-row { margin: 6px 0 10px; }
.operation-row:last-child { margin-bottom: 0; }
.operation-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: .86rem; }
.operation-row progress { width: 100%; height: 10px; margin: 6px 0 2px; accent-color: var(--accent); }
.operation-row p { margin: 2px 0 0; color: var(--muted); font-size: .8rem; }
.repo-blockers { margin: 10px 0; padding: 8px 10px; border: 1px solid var(--warn); border-radius: 6px; color: var(--warn); font-size: .82rem; }
.repo-blockers strong { display: block; margin-bottom: 2px; }
.repo-blockers ul { margin: 4px 0 0; padding-left: 20px; }
.repo-ready { margin: 10px 0; color: var(--good); font-size: .82rem; }
.select-label { display: inline-flex; align-items: center; gap: 5px; font-size: .82rem; cursor: pointer; }
.project-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.verification { margin-top: 3px; color: var(--muted); font-size: .78rem; }
.verification.warn { color: var(--warn); }
.row-blocker { margin: 4px 0 0; color: var(--warn); font-size: .76rem; }
.problems details { margin: 6px 0; color: var(--ink); }
.problem-group summary { cursor: pointer; color: var(--bad); }
.problem-group li { margin: 4px 0; }
.exclude-rules { margin-top: 8px; color: var(--muted); font-size: .8rem; }
.repository { margin: 10px 0; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); }
.repository > details > summary { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; list-style: none; cursor: pointer; padding: 12px 14px; }
.repository > details > summary::-webkit-details-marker { display: none; }
.repository > details > summary::before { content: '▸'; flex: none; color: var(--muted); line-height: 1; transition: transform .15s; }
.repository > details[open] > summary::before { transform: rotate(90deg); }
.repository > details[open] > summary { border-bottom: 1px solid var(--line); }
.repo-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.repo-heading strong { font-size: 1rem; }
.repo-counts { font-size: .84rem; }
.repo-meta { margin-left: auto; font-size: .84rem; text-align: right; }
.repo-body { padding: 12px 14px 14px; }
.repo-toolbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px 12px; }
.repo-links { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: .84rem; }
.status { display: inline-block; padding: 1px 8px; border: 1px solid var(--line); border-radius: 999px; font-size: .72rem; font-weight: 600; color: var(--muted); }
.status-updates, .status-review, .status-pending { color: var(--warn); }
.status-clean, .status-succeeded { color: var(--good); }
.status-error, .status-failed { color: var(--bad); }
a { color: var(--accent); }
code { padding: 1px 4px; border-radius: 4px; background: var(--code); font-size: .82em; overflow-wrap: anywhere; }
.project { margin-top: 12px; }
.project-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
.table-scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: .84rem; }
th, td { padding: 7px 8px; text-align: left; vertical-align: top; border-top: 1px solid var(--line); }
thead th { color: var(--muted); font-weight: 500; }
.select-cell { width: 30px; }
.package-cell { min-width: 180px; }
.package-cell small { display: block; margin-top: 2px; color: var(--muted); font-weight: 400; }
.versions-cell { min-width: 150px; white-space: nowrap; }
.version { font-variant-numeric: tabular-nums; }
.candidate { display: block; color: var(--muted); font-size: .78rem; }
.action-cell { min-width: 260px; }
.action { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: .72rem; font-weight: 650; border: 1px solid var(--line); }
.action-update { color: var(--good); }
.action-manual { color: var(--warn); }
.action-blocked { color: var(--bad); }
.reason { margin: 4px 0 0; color: var(--muted); font-size: .78rem; }
.row-actions { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
.technical { margin-top: 6px; color: var(--muted); font-size: .78rem; }
.technical summary { cursor: pointer; }
.technical dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 10px; margin: 6px 0; }
.technical dt { color: var(--muted); }
.technical dd { margin: 0; overflow-wrap: anywhere; }
.problems { margin-top: 12px; color: var(--bad); }
.problems ul, .technical ul, .defer-rules ul { margin: 6px 0; padding-left: 20px; }
.defer-rules { margin-top: 10px; padding: 8px 10px; border: 1px dashed var(--line); border-radius: 6px; font-size: .8rem; }
.defer-rules li { margin: 4px 0; }
.jobs-section { margin-top: 26px; }
.job { margin: 8px 0; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); }
.job-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; }
.job-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.job progress { width: 100%; height: 8px; margin: 8px 0 2px; }
.job p { margin: 4px 0; font-size: .82rem; }
.job pre, .modal pre { max-height: 420px; overflow: auto; padding: 10px; border-radius: 6px; background: var(--code); font-size: .78rem; white-space: pre; }
.modal { position: fixed; inset: 0; z-index: 30; display: flex; align-items: center; justify-content: center; padding: 20px; background: rgba(0, 0, 0, .5); }
.modal-card { width: min(760px, 100%); max-height: 90vh; overflow: auto; padding: 16px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); box-shadow: 0 12px 40px rgba(0, 0, 0, .3); }
.modal-header { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 10px; }
.modal-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 12px; }
.modal label { display: block; margin: 8px 0 2px; font-size: .84rem; }
.modal input[type='text'] { width: 100%; padding: 7px 9px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--ink); font: inherit; }
.modal-error { color: var(--bad); font-size: .84rem; }
.update-preview { margin: 8px 0; padding-left: 20px; font-size: .84rem; }
input[type='checkbox'] { width: 15px; height: 15px; accent-color: var(--accent); cursor: pointer; }
[hidden] { display: none !important; }
.visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
@media (max-width: 760px) { body { padding: 12px; } .toolbar { grid-template-columns: minmax(0, 1fr); position: static; } .selection-actions { justify-content: flex-start; } .repo-meta { margin-left: 0; text-align: left; } }`;

const clientScript = `<script>
(() => {
	const token = document.querySelector('meta[name="dashboard-token"]').content;
	const dashboardPrompt = ${dashboardPrompt.toString()};
	const dashboardCommands = ${dashboardCommands.toString()};
	const dashboardCliBlockReason = ${dashboardCliBlockReason.toString()};
	const statusLabels = {updates: 'Updates available', review: 'Needs review', deferred: 'Postponed', clean: 'Up to date', unsupported: 'No npm/pnpm project', skipped: 'Skipped', error: 'Needs attention'};
	const statusRank = {error: 0, updates: 1, review: 2, deferred: 3, clean: 4, unsupported: 5, skipped: 6};
	const sectionLabels = {dependencies: 'Prod', devDependencies: 'Dev', optionalDependencies: 'Optional', peerDependencies: 'Peer'};
	const jobStatusLabels = {queued: 'Queued', running: 'Running', succeeded: 'Succeeded', failed: 'Failed', cancelled: 'Cancelled'};
	const repositoriesEl = document.querySelector('#repositories');
	const jobsEl = document.querySelector('#jobs');
	const noticeEl = document.querySelector('#notice');
	const connectionEl = document.querySelector('#connection');
	const operationProgressEl = document.querySelector('#operation-progress');
	const showLinkedInput = document.querySelector('#show-linked');
	const modal = document.querySelector('#modal');
	const modalTitle = document.querySelector('#modal-title');
	const modalBody = document.querySelector('#modal-body');
	const modalError = document.querySelector('#modal-error');
	const modalConfirm = document.querySelector('#modal-confirm');
	const modalCancel = document.querySelector('#modal-cancel');
	const searchInput = document.querySelector('#repo-search');
	const statusFilter = document.querySelector('#repo-status');
	const sortSelect = document.querySelector('#repo-sort');
	const selectAll = document.querySelector('#select-all-updates');
	const selectCompatible = document.querySelector('#select-cli-compatible');
	const selectionCount = document.querySelector('#selection-count');
	const selectionHint = document.querySelector('#selection-hint');
	const updateSelected = document.querySelector('#update-selected');
	const updateAll = document.querySelector('#update-all');
	const refreshAll = document.querySelector('#refresh-all');
	const copyPrompt = document.querySelector('#copy-ai-prompt');
	const copyCommands = document.querySelector('#copy-cli-commands');
	let state = null;
	let selected = new Map();
	const openRepos = new Map();
	let modalAction = null;

	function esc(value) {
		return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
	}

	function formatTime(value) {
		return value ? value.replace('T', ' ').slice(0, 16) + ' UTC' : 'never';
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

	function isSelectableFinding(finding) {
		return finding.status === 'update' || finding.status === 'manual' || finding.status === 'blocked';
	}

	function selectableFindings(repo, projectPath) {
		if (!repo || !repo.report) {
			return [];
		}
		return repo.report.findings.filter((finding) => isSelectableFinding(finding) && (projectPath === undefined || finding.project === projectPath));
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

	function updateSelections(repo, projectPath) {
		if (!state) {
			return [];
		}
		return state.repositories
			.filter((item) => repo === undefined || item.name === repo.name)
			.filter((item) => item.writable && !item.busy && item.report && item.report.problems.length === 0)
			.flatMap((item) =>
				(item.report ? item.report.findings : [])
					.filter((finding) => finding.status === 'update' && finding.target && (projectPath === undefined || finding.project === projectPath))
					.map((finding) => ({repository: item.name, id: finding.id, target: finding.target})),
			);
	}

	function pruneSelection() {
		if (!state) {
			selected = new Map();
			return;
		}
		for (const [key, item] of selected) {
			const repo = repoByName(item.repository);
			const finding = repo && repo.report ? repo.report.findings.find((candidate) => candidate.id === item.id) : undefined;
			if (!finding || finding.status !== item.status || (finding.target || null) !== item.target) {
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
		const lockfile = project && project.lockfile ? (project.workspace === '.' ? project.lockfile : project.workspace + '/' + project.lockfile) : null;
		const quote = (value) => "'" + String(value).replaceAll("'", "'\\\\''") + "'";
		const verification = project && project.verify && project.verify.length
			? ['- ' + project.verify.map(quote).join(' ')]
			: ['- Run the project’s configured checks. Local dependency-maintainer updates require a verification command in dependency-maintainer.config.json.'];
		if (project && project.verifyWarning) {
			verification.push('- Warning: ' + project.verifyWarning);
		}
		const versions = ['declared ' + finding.declared, 'locked ' + (finding.current || 'unknown'), 'latest ' + (finding.latest || 'unknown')];
		if (finding.target) {
			versions.push('target ' + finding.target);
		}
		const defaultBranch = repo.report ? repo.report.defaultBranch : '';
		return {
			repository: repo.name,
			repositoryUrl: repo.url,
			localPath: repo.localPath,
			...(repo.localKind ? {localKind: repo.localKind} : {}),
			localReady: repo.localReady,
			...(repo.url ? {cloneUrl: (repo.url.endsWith('/') ? repo.url.slice(0, -1) : repo.url) + '.git'} : {}),
			...(defaultBranch ? {branch: defaultBranch} : {}),
			project: finding.project,
			manager: project ? project.manager : null,
			workspace: project ? project.workspace : null,
			lockfile,
			verification,
			package: finding.package,
			section: finding.section,
			declared: finding.declared,
			current: finding.current || null,
			latest: finding.latest || null,
			target: finding.target || null,
			status: finding.status,
			reason: finding.reason,
			id: finding.id,
			line: '- ' + finding.package + ' (' + (sectionLabels[finding.section] || finding.section) + '): ' + versions.join(', ') + '. ' + finding.reason,
			cliEligible: finding.status === 'update' && repo.localPath !== null,
		};
	}

	function selectedPayloads() {
		return selectedList().map(payloadFor).filter(Boolean);
	}

	function activeJobs() {
		return state ? state.jobs.filter((job) => job.status === 'queued' || job.status === 'running') : [];
	}

	function attentionRepo(repo) {
		const report = repo.report;
		return Boolean(report && (report.status === 'error' || report.status === 'updates' || report.status === 'review' || report.checks === 'failure'));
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
		if (!project) {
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
			blockers.push('Skipped by the fleet configuration.');
			return blockers;
		}
		if (!repo.writable) {
			blockers.push('Read-only: no writable local working copy.');
			return blockers;
		}
		if (report.problems.length > 0) {
			const count = report.problems.length;
			blockers.push(count + ' scan problem' + (count === 1 ? '' : 's') + ' must be resolved before automatic updates. Exclude fixture or template directories to keep discovery focused.');
		}
		const ready = report.findings.filter((finding) => finding.status === 'update').length;
		if (blockers.length === 0 && ready === 0) {
			const review = report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'blocked').length;
			blockers.push(
				review > 0
					? 'No automatic updates are ready: ' + review + ' dependenc' + (review === 1 ? 'y requires' : 'ies require') + ' review.'
					: 'No compatible automatic updates are available.',
			);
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
		if (!report.problems.length) {
			return '';
		}
		const groups = new Map();
		for (const problem of report.problems) {
			const cause = problemCause(problem.message);
			const entries = groups.get(cause) || [];
			entries.push(problem);
			groups.set(cause, entries);
		}
		const sections = [...groups].map(([cause, problems]) => {
			const items = problems.map((problem) => {
				const prefix = problemPrefix(problem.message);
				const subject = prefix
					? '<code>' + esc(prefix) + '</code> in <code>' + esc(problem.project) + '</code>'
					: '<code>' + esc(problem.project) + '</code>';
				const exclude = problem.project !== '.'
					? ' <button type="button" data-action="exclude" data-repository="' + esc(repo.name) + '" data-path="' + esc(problem.project) + '">Exclude path…</button>'
					: '';
				return '<li>' + subject + exclude + '</li>';
			}).join('');
			return '<details class="problem-group"' + (problems.length <= 8 ? ' open' : '') + '><summary><strong>' + esc(cause) + '</strong> · ' + problems.length + ' location' + (problems.length === 1 ? '' : 's') + '</summary><ul>' + items + '</ul></details>';
		}).join('');
		return '<section class="problems"><h4>Scan problems (' + report.problems.length + ')</h4><p class="muted">Scan problems block automatic updates for this repository. Fix the problem or exclude unrelated fixture and template directories.</p>' + sections + '</section>';
	}

	function renderExcludeRules(repo) {
		if (!repo.excludeRules || repo.excludeRules.length === 0) {
			return '';
		}
		return '<div class="exclude-rules">Configured exclusions: ' + repo.excludeRules.map((rule) => '<code>' + esc(rule) + '</code>').join(' ') + '</div>';
	}

	function counts(repo) {
		const report = repo.report;
		if (!report) {
			return activityLabel(repo) || 'Not scanned yet';
		}
		const review = report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'blocked').length;
		const deferred = report.findings.filter((finding) => finding.status === 'deferred').length;
		const parts = [];
		if (report.totals.eligible > 0) {
			parts.push(report.totals.eligible + ' update' + (report.totals.eligible === 1 ? '' : 's'));
		}
		if (review > 0) {
			parts.push(review + ' review' + (review === 1 ? '' : 's'));
		}
		if (deferred > 0) {
			parts.push(deferred + ' postponed');
		}
		if (report.problems.length > 0) {
			parts.push(report.problems.length + ' problem' + (report.problems.length === 1 ? '' : 's'));
		}
		return parts.join(' · ') || statusLabels[report.status];
	}

	function applyFilters() {
		if (!state) {
			return;
		}
		const query = (searchInput.value || '').trim().toLowerCase();
		const filter = statusFilter.value;
		let sort = sortSelect.value;
		if (sort === 'attention' && activeJobs().length > 0) {
			sort = 'name';
		}
		const visible = state.repositories.filter((repo) => {
			const report = repo.report;
			const status = report ? report.status : 'pending';
			const attention = attentionRepo(repo);
			let statusMatch = true;
			if (filter === 'attention') {
				statusMatch = attention;
			} else if (filter !== 'all') {
				statusMatch = status === filter;
			}
			if (!statusMatch) {
				return false;
			}
			if (!query) {
				return true;
			}
			const text = [
				repo.name,
				report ? report.reason || '' : '',
				...(report ? report.findings.map((finding) => finding.package + ' ' + finding.project) : []),
				...(report ? report.problems.map((problem) => problem.project + ' ' + problem.message) : []),
			].join(' ').toLowerCase();
			return text.includes(query);
		});
		visible.sort((left, right) => {
			const leftStatus = left.report ? left.report.status : 'pending';
			const rightStatus = right.report ? right.report.status : 'pending';
			if (sort === 'name') {
				return left.name.localeCompare(right.name);
			}
			if (sort === 'updates') {
				return ((right.report ? right.report.totals.eligible : 0) - (left.report ? left.report.totals.eligible : 0)) || left.name.localeCompare(right.name);
			}
			if (sort === 'recent') {
				return String(right.scannedAt || '').localeCompare(String(left.scannedAt || '')) || left.name.localeCompare(right.name);
			}
			if (sort === 'problems') {
				return ((right.report ? right.report.problems.length : 0) - (left.report ? left.report.problems.length : 0)) || left.name.localeCompare(right.name);
			}
			const difference = (statusRank[leftStatus] === undefined ? 7 : statusRank[leftStatus]) - (statusRank[rightStatus] === undefined ? 7 : statusRank[rightStatus]);
			return difference || left.name.localeCompare(right.name);
		});
		return visible;
	}

	function renderFinding(repo, finding) {
		const report = repo.report;
		const selectable = isSelectableFinding(finding);
		const key = selectionKey(repo.name, finding.id, finding.target || null);
		const checked = selected.has(key) ? ' checked' : '';
		const selector = selectable
			? '<label class="select-box"><input type="checkbox" class="update-select" aria-label="Select ' + esc(finding.package) + ' in ' + esc(repo.name) + '" data-repository="' + esc(repo.name) + '" data-id="' + esc(finding.id) + '"' + checked + '><span class="visually-hidden">Select</span></label>'
			: '<span class="not-selectable">—</span>';
		const current = finding.current || '—';
		const latest = finding.latest || '—';
		const candidate = finding.target && finding.target !== finding.latest ? '<span class="candidate">candidate ' + esc(finding.target) + '</span>' : '';
		const versions = finding.current === undefined && finding.latest === undefined
			? esc(finding.declared)
			: '<span class="version">' + esc(current) + ' → ' + esc(latest) + '</span>' + candidate;
		const details = [
			['Finding ID', finding.id],
			['Declared', finding.declared],
			['Locked', finding.current || '—'],
			['Latest', finding.latest || '—'],
		];
		if (finding.target !== undefined) {
			details.push(['Candidate', finding.target]);
		}
		if (finding.replacement !== undefined) {
			details.push(['Replacement', finding.replacement]);
		}
		const detailHtml = '<details class="technical"><summary>Details</summary><dl>' + details.map((row) => '<dt>' + esc(row[0]) + '</dt><dd><code>' + esc(row[1]) + '</code></dd>').join('') + '</dl></details>';
		const actions = [];
		const canUpdate = finding.status === 'update' && repo.writable && !repo.busy && report.problems.length === 0 && finding.target;
		let rowBlocker = '';
		if (finding.status === 'update' && !canUpdate) {
			const blockers = updateBlockers(repo);
			rowBlocker = blockers[0] || 'Automatic update is not available.';
			actions.push('<button type="button" disabled title="' + esc(rowBlocker) + '">Update</button>');
		} else if (canUpdate) {
			actions.push('<button type="button" class="primary" data-action="update-one" data-repository="' + esc(repo.name) + '" data-id="' + esc(finding.id) + '" data-target="' + esc(finding.target) + '">Update</button>');
		}
		const canPostpone = report.status !== 'skipped' && !repo.busy && finding.status !== 'linked' && finding.status !== 'unsupported';
		if (canPostpone) {
			actions.push('<button type="button" data-action="postpone" data-repository="' + esc(repo.name) + '" data-id="' + esc(finding.id) + '">Postpone</button>');
		}
		const action = finding.status === 'update' ? 'Update' : finding.status === 'manual' ? 'Review' : finding.status === 'blocked' ? 'Blocked' : finding.status;
		return '<tr>'
			+ '<td class="select-cell">' + selector + '</td>'
			+ '<th scope="row" class="package-cell">' + esc(finding.package) + '<small>' + esc(sectionLabels[finding.section] || finding.section) + '</small></th>'
			+ '<td class="versions-cell">' + versions + '</td>'
			+ '<td class="action-cell"><span class="action action-' + esc(finding.status) + '">' + esc(action) + '</span><p class="reason">' + esc(finding.reason) + '</p>'
			+ (rowBlocker ? '<p class="row-blocker">' + esc(rowBlocker) + '</p>' : '')
			+ (actions.length ? '<div class="row-actions">' + actions.join('') + '</div>' : '')
			+ detailHtml + '</td></tr>';
	}

	function renderProjects(repo) {
		const report = repo.report;
		if (!report) {
			return '';
		}
		const showLinked = showLinkedInput.checked;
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
			return '<p class="muted">No supported projects or outdated dependencies.</p>';
		}
		return [...groups].map(([path, allFindings]) => {
			const hiddenLinked = showLinked ? 0 : allFindings.filter((finding) => finding.status === 'linked').length;
			const findings = showLinked ? allFindings : allFindings.filter((finding) => finding.status !== 'linked');
			if (allFindings.length > 0 && findings.length === 0) {
				return '';
			}
			const project = report.projects.find((entry) => entry.path === path);
			const details = [];
			if (project) {
				details.push('workspace root ' + project.workspace);
				details.push(project.lockfile ? (project.workspace === '.' ? project.lockfile : project.workspace + '/' + project.lockfile) : 'no lockfile');
			}
			const selectable = findings.filter(isSelectableFinding).length;
			const projectUpdates = updateSelections(repo, path);
			const rows = findings.length ? findings.map((finding) => renderFinding(repo, finding)).join('') : '<tr><td colspan="4" class="muted">No outdated dependencies.</td></tr>';
			const heading = path === '.' ? 'Root project' : path;
			const tools = [];
			if (selectable > 0) {
				tools.push('<label class="select-label"><input type="checkbox" class="project-select" data-repository="' + esc(repo.name) + '" data-project="' + esc(path) + '"> Select project</label>');
			}
			if (projectUpdates.length > 0) {
				tools.push('<button type="button" class="primary" data-action="update-project" data-repository="' + esc(repo.name) + '" data-project="' + esc(path) + '">Update project</button>');
			}
			const linkedNote = hiddenLinked > 0 ? '<span class="muted"> · ' + hiddenLinked + ' linked hidden</span>' : '';
			return '<section class="project" data-project="' + esc(path) + '"><header class="project-header"><div><h4>' + esc(heading) + '</h4><span class="muted">' + esc((project ? project.manager : 'unknown') + ' · ' + details.join(' · ')) + '</span>' + linkedNote + verificationHtml(project) + '</div>'
				+ (tools.length ? '<div class="project-tools">' + tools.join('') + '</div>' : '')
				+ '</header>'
				+ '<div class="table-scroll"><table class="outdated"><thead><tr><th class="select-cell"><span class="visually-hidden">Select</span></th><th>Package</th><th>Versions</th><th>Action</th></tr></thead><tbody>' + rows + '</tbody></table></div></section>';
		}).join('');
	}

	function renderDeferRules(repo) {
		if (repo.deferRules.length === 0) {
			return '';
		}
		const items = repo.deferRules.map((rule) => '<li><code>' + esc(rule.package) + '</code>' + (rule.project ? ' in <code>' + esc(rule.project) + '</code>' : '') + ' postponed to <code>' + esc(rule.to) + '</code>: ' + esc(rule.reason) + ' <button type="button" data-action="remove-defer" data-repository="' + esc(repo.name) + '" data-index="' + rule.index + '"' + (repo.busy ? ' disabled' : '') + '>Remove rule</button></li>').join('');
		return '<section class="defer-rules"><strong>Persistent defer rules</strong><ul>' + items + '</ul></section>';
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
			rows.push('<dt>Latest release</dt><dd><a href="' + esc(report.latestRelease.url) + '" rel="noreferrer">' + esc(report.latestRelease.tag) + '</a></dd>');
		}
		if (report.deployment) {
			rows.push('<dt>Deployment</dt><dd>' + esc(report.deployment.environment + ': ' + report.deployment.state + ' (' + formatTime(report.deployment.createdAt) + ')') + '</dd>');
		}
		return '<details class="technical"><summary>Repository metadata</summary><dl>' + rows.join('') + '</dl></details>';
	}

	function workingCopyLabel(repo) {
		if (!repo.localPath) {
			return '<span class="muted">No working copy available</span>';
		}
		const code = '<code>' + esc(repo.localPath) + '</code>';
		if (repo.localKind === 'managed') {
			return repo.localReady
				? '<span class="muted">Managed working copy: ' + code + '</span>'
				: '<span class="muted">Managed working copy (created on update): ' + code + '</span>';
		}
		if (repo.localKind === 'discovered') {
			return '<span class="muted">Discovered working copy: ' + code + '</span>';
		}
		if (repo.localKind === 'configured' && !repo.localReady) {
			return '<span class="muted">Configured working copy missing: ' + code + '</span>';
		}
		return '<span class="muted">Local path: ' + code + '</span>';
	}

	function renderRepository(repo) {
		const report = repo.report;
		const status = report ? report.status : 'pending';
		const activity = activityLabel(repo);
		const attention = attentionRepo(repo);
		const defaultOpen = status !== 'skipped' && (attention || status === 'pending');
		const isOpen = openRepos.has(repo.name) ? openRepos.get(repo.name) : defaultOpen;
		const eligible = updateSelections(repo);
		const blockers = updateBlockers(repo);
		const selectableCount = selectableFindings(repo).length;
		const repoPayload = selectedPayloads().filter((item) => item.repository === repo.name);
		const repoCliBlocked = dashboardCliBlockReason(repoPayload) !== '';
		const canRefresh = report ? report.status !== 'skipped' : true;
		const canUpdateRepo = repo.writable && !repo.busy && report && report.problems.length === 0 && eligible.length > 0;
		const canInspect = repo.localPath !== null && repo.localReady && report !== null && report.projects.length > 0 && !repo.busy;
		const meta = [
			report ? esc(report.defaultBranch) : '',
			workingCopyLabel(repo),
			...(repo.private ? ['private'] : []),
			...(repo.archived ? ['archived'] : []),
			...(repo.fork ? ['fork'] : []),
			...(report && report.checks !== 'none' ? ['CI ' + esc(report.checks)] : []),
		].filter(Boolean);
		const readiness = blockers.length
			? '<div class="repo-blockers"><strong>' + (eligible.length > 0 ? 'Automatic updates temporarily unavailable' : 'Automatic updates unavailable') + '</strong><ul>' + blockers.map((blocker) => '<li>' + esc(blocker) + '</li>').join('') + '</ul></div>'
			: eligible.length > 0
				? '<div class="repo-ready">' + eligible.length + ' compatible update' + (eligible.length === 1 ? '' : 's') + ' ready to apply.</div>'
				: '';
		const warnings = report && report.warnings.length
			? '<details class="technical"><summary>Metadata warnings (' + report.warnings.length + ')</summary><ul>' + report.warnings.map((warning) => '<li>' + esc(warning) + '</li>').join('') + '</ul></details>'
			: '';
		const updateTitle = canUpdateRepo ? '' : ' title="' + esc(blockers[0] || 'No eligible automatic updates.') + '"';
		return '<section id="repo-' + esc(repo.name) + '" class="repository" data-repository="' + esc(repo.name) + '">'
			+ '<details' + (isOpen ? ' open' : '') + '><summary><span class="repo-heading"><strong>' + esc(repo.name) + '</strong><span class="status status-' + esc(status) + '">' + esc(report ? statusLabels[status] : (activity || 'Not scanned')) + '</span>'
			+ (repo.busy && activity ? '<span class="status status-pending">' + esc(activity) + '</span>' : '') + '</span>'
			+ '<span class="repo-counts">' + esc(counts(repo)) + '</span>'
			+ '<span class="repo-meta muted">' + meta.join(' · ') + '</span></summary>'
			+ '<div class="repo-body">'
			+ '<div class="repo-toolbar"><div class="repo-links">' + (repo.url ? '<a href="' + esc(repo.url) + '" rel="noreferrer">View on GitHub</a>' : '')
			+ (repo.writable
				? '<span class="muted">' + (repo.localReady ? 'Local updates enabled' : 'Working copy will be created on update') + '</span>'
				: '<span class="muted">Read-only</span>')
			+ (repo.scannedAt ? '<span class="muted">Scanned ' + esc(formatTime(repo.scannedAt)) + '</span>' : '')
			+ (selectableCount > 0 ? '<label class="select-label"><input type="checkbox" class="repo-select" data-repository="' + esc(repo.name) + '"> Select repository</label>' : '')
			+ '</div><div class="repo-toolbar"><button type="button" data-action="refresh" data-repository="' + esc(repo.name) + '"' + (!canRefresh || repo.busy ? ' disabled' : '') + '>Refresh</button>'
			+ '<button type="button" class="primary" data-action="update-repo" data-repository="' + esc(repo.name) + '"' + (!canUpdateRepo ? ' disabled' : '') + updateTitle + '>Update repository</button>'
			+ '<button type="button" data-action="changes" data-repository="' + esc(repo.name) + '"' + (!canInspect ? ' disabled' : '') + '>View changes</button>'
			+ '<button type="button" data-action="copy-repo-ai" data-repository="' + esc(repo.name) + '"' + (repoPayload.length ? '' : ' disabled') + '>Copy AI prompt</button>'
			+ '<button type="button" data-action="copy-repo-cli" data-repository="' + esc(repo.name) + '"' + (repoPayload.length && !repoCliBlocked ? '' : ' disabled') + '>Copy CLI commands</button>'
			+ '</div></div>'
			+ readiness
			+ renderDeferRules(repo)
			+ renderExcludeRules(repo)
			+ renderProjects(repo)
			+ (report ? renderProblems(report, repo) : '')
			+ warnings + renderMetadata(repo)
			+ '</div></details></section>';
	}

	function renderRepositories() {
		const visible = applyFilters();
		if (!visible) {
			return;
		}
		const scrollY = window.scrollY;
		repositoriesEl.innerHTML = visible.length
			? visible.map(renderRepository).join('')
			: '<p class="muted">No repositories match the current filters.</p>';
		window.scrollTo(0, scrollY);
	}

	function formatElapsed(milliseconds) {
		const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
		const minutes = Math.floor(totalSeconds / 60);
		const seconds = totalSeconds % 60;
		return (minutes > 0 ? minutes + 'm ' : '') + seconds + 's';
	}

	function renderOperationProgress() {
		const active = activeJobs();
		if (active.length === 0) {
			operationProgressEl.hidden = true;
			operationProgressEl.innerHTML = '';
			return;
		}
		const now = Date.now();
		operationProgressEl.hidden = false;
		operationProgressEl.innerHTML = active.map((job) => {
			const total = Math.max(1, job.progress.total || job.repositoryNames.length || 1);
			const completed = job.progress.completed || 0;
			const percent = Math.min(100, Math.round((completed / total) * 100));
			const activeNames = job.progress.active || [];
			const started = Date.parse(job.startedAt || job.createdAt) || now;
			return '<div class="operation-row">'
				+ '<div class="operation-head"><strong>' + esc(job.label) + '</strong><span class="status status-' + esc(job.status) + '">' + esc(jobStatusLabels[job.status]) + '</span>'
				+ '<span class="muted">' + completed + ' / ' + total + ' repositories · ' + percent + '%</span>'
				+ '<span class="muted">Elapsed <span class="elapsed" data-started="' + started + '">' + esc(formatElapsed(now - started)) + '</span></span>'
				+ '<button type="button" class="danger" data-action="cancel-job" data-job="' + esc(job.id) + '">Cancel</button></div>'
				+ '<progress max="' + total + '" value="' + Math.min(completed, total) + '" aria-label="' + esc(job.label) + ' progress"></progress>'
				+ '<p>' + (activeNames.length ? 'Currently scanning: ' + esc(activeNames.join(', ')) : esc(job.message || jobStatusLabels[job.status])) + '</p>'
				+ '</div>';
		}).join('');
	}

	function renderJob(job) {
		const active = job.status === 'queued' || job.status === 'running';
		const total = Math.max(1, job.progress.total);
		const progress = '<progress max="' + total + '" value="' + Math.min(job.progress.completed, total) + '" aria-label="Operation progress"></progress>';
		const actions = [];
		if (active) {
			actions.push('<button type="button" class="danger" data-action="cancel-job" data-job="' + esc(job.id) + '">Cancel</button>');
		}
		if (job.status === 'failed' || job.status === 'cancelled') {
			actions.push('<button type="button" data-action="retry-job" data-job="' + esc(job.id) + '">Retry</button>');
		}
		const failures = job.result && job.result.failures.length
			? '<div class="problems"><strong>Failed repositories</strong><ul>' + job.result.failures.map((failure) => '<li><strong>' + esc(failure.repository) + '</strong>: ' + esc(failure.message) + '</li>').join('') + '</ul></div>'
			: '';
		const files = job.result && job.result.changedFiles.length
			? '<p class="muted">Changed: ' + job.result.changedFiles.map((file) => '<code>' + esc(file.repository + ': ' + file.path) + '</code>').join(' ') + '</p>'
			: '';
		const logs = job.logs.length
			? '<details class="technical"><summary>Logs (' + job.logs.length + ')</summary><pre>' + esc(job.logs.join('\\n')) + '</pre></details>'
			: '';
		const activeNames = job.progress.active || [];
		const activity = activeNames.length ? activeNames.join(', ') : job.progress.current || '';
		return '<article class="job"><div class="job-header"><div><strong>' + esc(job.label) + '</strong> <span class="status status-' + esc(job.status) + '">' + esc(jobStatusLabels[job.status]) + '</span></div><div class="job-actions">' + actions.join('') + '</div></div>'
			+ progress
			+ '<p class="muted">' + esc(job.message || jobStatusLabels[job.status]) + (activity && active ? ' · ' + esc(activity) : '') + ' · ' + esc(formatTime(job.createdAt)) + '</p>'
			+ failures + files + logs + '</article>';
	}

	function renderJobs() {
		if (!state.jobs.length) {
			jobsEl.innerHTML = '<p class="muted">No operations yet.</p>';
			return;
		}
		jobsEl.innerHTML = state.jobs.map(renderJob).join('');
	}

	function syncSelection() {
		if (!state) {
			return;
		}
		const allSelectable = state.repositories.flatMap((repo) =>
			selectableFindings(repo).map((finding) => ({repo, finding, key: selectionKey(repo.name, finding.id, finding.target || null)})),
		);
		const totalSelected = allSelectable.filter((entry) => selected.has(entry.key)).length;
		if (selectAll) {
			selectAll.checked = allSelectable.length > 0 && totalSelected === allSelectable.length;
			selectAll.indeterminate = totalSelected > 0 && totalSelected < allSelectable.length;
			selectAll.disabled = allSelectable.length === 0;
		}
		const list = selectedList();
		const eligibleUpdates = selectedEligibleUpdates();
		if (selectionCount) {
			selectionCount.textContent = list.length + ' selected · ' + eligibleUpdates.length + ' ready to update';
		}
		if (updateSelected) {
			updateSelected.disabled = eligibleUpdates.length === 0;
		}
		if (copyPrompt) {
			copyPrompt.disabled = list.length === 0;
		}
		const payload = selectedPayloads();
		const blockedReason = dashboardCliBlockReason(payload);
		if (selectCompatible) {
			selectCompatible.disabled = updateSelections().length === 0;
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
		for (const input of repositoriesEl.querySelectorAll('.repo-select')) {
			const repo = repoByName(input.dataset.repository);
			if (repo) {
				syncInput(input, repo, selectableFindings(repo));
			}
		}
		for (const input of repositoriesEl.querySelectorAll('.project-select')) {
			const repo = repoByName(input.dataset.repository);
			if (repo) {
				syncInput(input, repo, selectableFindings(repo, input.dataset.project));
			}
		}
		for (const button of repositoriesEl.querySelectorAll('[data-action="copy-repo-ai"], [data-action="copy-repo-cli"]')) {
			const repoPayload = payload.filter((item) => item.repository === button.dataset.repository);
			button.disabled =
				!repoPayload.length || (button.dataset.action === 'copy-repo-cli' && dashboardCliBlockReason(repoPayload) !== '');
		}
		if (selectionHint) {
			const hints = [];
			if (blockedReason) {
				hints.push(blockedReason);
			}
			if (list.some((item) => item.status !== 'update')) {
				hints.push('Manual-review and blocked selections are included in AI prompts but are not applied by Update selected.');
			}
			selectionHint.textContent = list.length
				? hints.join(' ')
				: 'Select compatible updates to apply verified changes, or select any review items to generate an AI prompt.';
		}
	}

	function renderMetrics() {
		const reports = state.repositories.map((repo) => repo.report).filter(Boolean);
		const findings = reports.flatMap((report) => report.findings);
		const values = {
			repositories: state.repositories.length,
			updates: findings.filter((finding) => finding.status === 'update').length,
			review: findings.filter((finding) => finding.status === 'manual' || finding.status === 'blocked').length,
			deferred: findings.filter((finding) => finding.status === 'deferred').length,
			errors: reports.filter((report) => report.status === 'error').length,
			active: activeJobs().length,
		};
		document.querySelector('#metric-repositories').textContent = String(values.repositories);
		document.querySelector('#metric-updates').textContent = String(values.updates);
		document.querySelector('#metric-review').textContent = String(values.review);
		document.querySelector('#metric-deferred').textContent = String(values.deferred);
		document.querySelector('#metric-errors').textContent = String(values.errors);
		document.querySelector('#metric-active').textContent = String(values.active);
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
		document.querySelector('#page-meta').textContent =
			state.owner + ' · ' + state.root + (active.length ? ' · scanning in progress' : ' · all scans complete') + (lastFinished ? ' · last operation ' + formatTime(lastFinished) : '');
		renderMetrics();
		renderOperationProgress();
		const refreshBusy = state.jobs.some((job) => (job.status === 'queued' || job.status === 'running') && job.kind === 'refresh' && job.repositoryNames.length > 1);
		refreshAll.disabled = refreshBusy;
		const updates = updateSelections();
		updateAll.disabled = updates.length === 0;
		renderRepositories();
		renderJobs();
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
						command: project && project.verify && project.verify.length ? project.verify.join(' ') : 'Not configured',
						warning: project && project.verifyWarning ? project.verifyWarning : '',
					});
				}
			}
			return '<li><strong>' + esc(repo ? repo.name : item.repository) + '</strong> · ' + esc(pkg) + ': <code>' + esc(from) + '</code> → <code>' + esc(item.target) + '</code>' + (replacement && replacement !== item.target ? ' <span class="muted">(declaration ' + esc(replacement) + ')</span>' : '') + '</li>';
		}).join('');
		const verificationRows = [...verifications.values()]
			.map((entry) => '<li><strong>' + esc(entry.repository) + '</strong>' + (entry.project !== '.' ? ' · ' + esc(entry.project) : '') + ': <code>' + esc(entry.command) + '</code>' + (entry.warning ? ' <span class="muted">(' + esc(entry.warning) + ')</span>' : '') + '</li>')
			.join('');
		openModal('Confirm dependency updates', '<p>Dependency-maintainer will rescan, stage each repository in a temporary copy, run the displayed verification command, and apply only successful changes. Changes remain uncommitted.</p><ul class="update-preview">' + rows + '</ul><p>Verification:</p><ul class="update-preview">' + verificationRows + '</ul>', {
			confirmLabel: 'Update ' + valid.length + ' dependenc' + (valid.length === 1 ? 'y' : 'ies'),
			onConfirm: async () => {
				await api('/api/update', {method: 'POST', body: {selection: valid.map((item) => ({repository: item.repository, id: item.id, target: item.target}))}});
				setNotice('Update queued. Progress appears under Operations.', 'ok');
			},
		});
	}

	function openExclude(repoName, defaultPath) {
		const path = String(defaultPath || '').replace(/^\\.\\/+/u, '').replace(/\\/+$/u, '');
		const html = '<p>Exclude a fixture, template, or generated directory from fleet discovery in <strong>' + esc(repoName) + '</strong>. The repository is refreshed after saving.</p>'
			+ '<label for="exclude-path">Relative directory path inside the repository</label>'
			+ '<input type="text" id="exclude-path" value="' + esc(path) + '" autocomplete="off">'
			+ '<p class="muted">Use the directory that contains the reported project, for example <code>test/fixtures</code>, <code>evaluation/fixtures</code>, or <code>src/templates</code>.</p>';
		openModal('Exclude path from scanning', html, {
			confirmLabel: 'Save exclusion and refresh',
			onConfirm: async () => {
				const value = document.querySelector('#exclude-path').value.trim();
				await api('/api/exclude', {method: 'POST', body: {repository: repoName, path: value}});
				setNotice('Exclusion saved. Refreshing ' + repoName + '.', 'ok');
			},
		});
	}

	function openPostpone(repoName, finding) {
		const repo = repoByName(repoName);
		if (!repo || !finding) {
			return;
		}
		const html = '<p><strong>' + esc(finding.package) + '</strong> in <strong>' + esc(repoName) + '</strong> (' + esc(finding.project) + '). Current ' + esc(finding.current || '—') + ', latest ' + esc(finding.latest || '—') + '.</p>'
			+ '<label for="defer-to">SemVer range to postpone (for example * for the whole package, or &gt;=2 for a major line)</label>'
			+ '<input type="text" id="defer-to" value="*" autocomplete="off">'
			+ '<label for="defer-reason">Reason (stored in dependency-maintainer.fleet.json)</label>'
			+ '<input type="text" id="defer-reason" value="Postponed in interactive dashboard." autocomplete="off">';
		openModal('Postpone update', html, {
			confirmLabel: 'Save and refresh',
			onConfirm: async () => {
				const to = document.querySelector('#defer-to').value.trim() || '*';
				const reason = document.querySelector('#defer-reason').value.trim();
				await api('/api/defer', {method: 'POST', body: {repository: repoName, package: finding.package, project: finding.project, to, reason}});
				setNotice('Defer rule saved. Refreshing ' + repoName + '.', 'ok');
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

	async function refreshRepository(name) {
		setNotice('', '');
		try {
			await api('/api/refresh', {method: 'POST', body: name ? {repository: name} : {}});
			setNotice(name ? 'Refresh queued for ' + name + '.' : 'Refresh queued for all repositories.', 'ok');
		} catch (error) {
			setNotice(error instanceof Error ? error.message : String(error), 'error');
		}
	}

	async function cancelJob(id) {
		try {
			await api('/api/jobs/' + encodeURIComponent(id) + '/cancel', {method: 'POST', body: {}});
		} catch (error) {
			setNotice(error instanceof Error ? error.message : String(error), 'error');
		}
	}

	async function retryJob(id) {
		try {
			await api('/api/jobs/' + encodeURIComponent(id) + '/retry', {method: 'POST', body: {}});
			setNotice('Operation queued again.', 'ok');
		} catch (error) {
			setNotice(error instanceof Error ? error.message : String(error), 'error');
		}
	}

	document.querySelector('#refresh-all').addEventListener('click', () => {
		void refreshRepository(undefined);
	});
	document.querySelector('#update-all').addEventListener('click', () => {
		openUpdateConfirmation(updateSelections());
	});
	document.querySelector('#update-selected').addEventListener('click', () => {
		openUpdateConfirmation(selectedEligibleUpdates());
	});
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
		selected = new Map();
		for (const repo of state.repositories) {
			for (const finding of selectableFindings(repo)) {
				if (finding.status === 'update' && repo.writable && !repo.busy && repo.report && repo.report.problems.length === 0) {
					setFindingsSelection(repo, [finding], true);
				}
			}
		}
		renderRepositories();
		syncSelection();
	});
	selectAll.addEventListener('change', () => {
		if (selectAll.checked) {
			for (const repo of state.repositories) {
				setFindingsSelection(repo, selectableFindings(repo), true);
			}
		} else {
			selected = new Map();
		}
		renderRepositories();
		syncSelection();
	});
	searchInput.addEventListener('input', renderRepositories);
	showLinkedInput.addEventListener('change', renderRepositories);
	statusFilter.addEventListener('change', renderRepositories);
	sortSelect.addEventListener('change', renderRepositories);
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
		if (event.key === 'Escape' && !modal.hidden) {
			closeModal();
		}
	});
	repositoriesEl.addEventListener('change', (event) => {
		const target = event.target;
		if (!(target instanceof HTMLInputElement) || !state) {
			return;
		}
		if (target.classList.contains('update-select')) {
			const repo = repoByName(target.dataset.repository);
			const finding = findingFor(target.dataset.repository, target.dataset.id);
			if (!repo || !finding) {
				return;
			}
			setFindingsSelection(repo, [finding], target.checked);
			syncSelection();
		} else if (target.classList.contains('repo-select')) {
			const repo = repoByName(target.dataset.repository);
			if (repo) {
				setFindingsSelection(repo, selectableFindings(repo), target.checked);
				renderRepositories();
				syncSelection();
			}
		} else if (target.classList.contains('project-select')) {
			const repo = repoByName(target.dataset.repository);
			if (repo) {
				setFindingsSelection(repo, selectableFindings(repo, target.dataset.project), target.checked);
				renderRepositories();
				syncSelection();
			}
		}
	});
	repositoriesEl.addEventListener('click', (event) => {
		const target = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
		if (!target || !state) {
			return;
		}
		const action = target.dataset.action;
		const repoName = target.dataset.repository;
		if (action === 'refresh' && repoName) {
			void refreshRepository(repoName);
		} else if (action === 'update-repo' && repoName) {
			openUpdateConfirmation(updateSelections(repoByName(repoName)));
		} else if (action === 'update-project' && repoName && target.dataset.project !== undefined) {
			openUpdateConfirmation(updateSelections(repoByName(repoName), target.dataset.project));
		} else if (action === 'exclude' && repoName && target.dataset.path) {
			openExclude(repoName, target.dataset.path);
		} else if (action === 'update-one' && repoName && target.dataset.id && target.dataset.target) {
			openUpdateConfirmation([{repository: repoName, id: target.dataset.id, target: target.dataset.target, status: 'update'}]);
		} else if (action === 'postpone' && repoName && target.dataset.id) {
			openPostpone(repoName, findingFor(repoName, target.dataset.id));
		} else if (action === 'changes' && repoName) {
			void showChanges(repoName);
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
		} else if (action === 'remove-defer' && repoName && target.dataset.index !== undefined) {
			const repo = repoByName(repoName);
			const rule = repo && repo.deferRules.find((item) => String(item.index) === target.dataset.index);
			if (!rule) {
				return;
			}
			openModal('Remove defer rule', '<p>Remove the rule for <strong>' + esc(rule.package) + '</strong> (' + esc(rule.to) + ')?</p>', {
				confirmLabel: 'Remove and refresh',
				danger: true,
				onConfirm: async () => {
					await api('/api/defer', {method: 'DELETE', body: {repository: repoName, index: rule.index}});
					setNotice('Defer rule removed.', 'ok');
				},
			});
		}
	});
	repositoriesEl.addEventListener('toggle', (event) => {
		const target = event.target;
		if (!(target instanceof HTMLDetailsElement)) {
			return;
		}
		const repository = target.closest('.repository');
		if (repository) {
			openRepos.set(repository.dataset.repository, target.open);
		}
	}, true);
	jobsEl.addEventListener('click', (event) => {
		const target = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
		if (!target || !target.dataset.job) {
			return;
		}
		if (target.dataset.action === 'cancel-job') {
			void cancelJob(target.dataset.job);
		} else if (target.dataset.action === 'retry-job') {
			void retryJob(target.dataset.job);
		}
	});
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

/** Renders the local live-server application shell with its session credential. */
export function renderWebDashboard(token: string): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="dashboard-token" content="${escapeHtml(token)}">
<title>Dependency maintainer</title>
<style>${styles}</style>
</head>
<body>
<main>
<header class="topbar">
	<div>
		<h1>Dependency maintainer</h1>
		<p id="page-meta" class="page-meta">Loading repositories…</p>
	</div>
	<div class="top-actions">
		<button type="button" id="refresh-all">Refresh all</button>
		<button type="button" id="update-all" class="primary" disabled>Update all</button>
	</div>
</header>
<section class="overview" aria-label="Overview">
	<span class="metric"><span class="metric-label">Repositories</span><strong id="metric-repositories" class="metric-count">0</strong></span>
	<span class="metric"><span class="metric-label">Compatible updates</span><strong id="metric-updates" class="metric-count">0</strong></span>
	<span class="metric"><span class="metric-label">Manual review</span><strong id="metric-review" class="metric-count">0</strong></span>
	<span class="metric"><span class="metric-label">Postponed</span><strong id="metric-deferred" class="metric-count">0</strong></span>
	<span class="metric"><span class="metric-label">Scan errors</span><strong id="metric-errors" class="metric-count">0</strong></span>
	<span class="metric"><span class="metric-label">Active operations</span><strong id="metric-active" class="metric-count">0</strong></span>
</section>
<section class="toolbar" aria-label="Update selection">
	<label><input type="checkbox" id="select-all-updates" disabled> Select all</label>
	<p id="selection-count" role="status" aria-live="polite">0 selected</p>
	<div class="selection-actions">
		<button type="button" id="select-cli-compatible" disabled>Select CLI-compatible updates</button>
		<button type="button" id="update-selected" class="primary" disabled>Update selected</button>
		<button type="button" id="copy-ai-prompt" disabled>Copy AI prompt</button>
		<button type="button" id="copy-cli-commands" disabled>Copy CLI commands</button>
	</div>
	<p id="selection-hint" class="selection-hint" role="status" aria-live="polite"></p>
	<div class="filters">
		<label>Search repositories or packages <input type="search" id="repo-search" placeholder="Filter by repository, project, or package"></label>
		<label><input type="checkbox" id="show-linked"> Show linked dependencies</label>
		<label>Status <select id="repo-status">
			<option value="all">All repositories</option>
			<option value="attention">Requiring attention</option>
			<option value="updates">Updates available</option>
			<option value="review">Needs review</option>
			<option value="deferred">Postponed</option>
			<option value="error">Scan errors</option>
			<option value="clean">Up to date</option>
			<option value="unsupported">No npm/pnpm project</option>
			<option value="skipped">Skipped</option>
		</select></label>
		<label>Sort <select id="repo-sort">
			<option value="attention">Requiring attention first</option>
			<option value="name">Name</option>
			<option value="updates">Most updates</option>
			<option value="recent">Recently scanned</option>
			<option value="problems">Most problems</option>
		</select></label>
	</div>
	<div id="operation-progress" class="operation-progress" role="status" aria-live="polite" hidden></div>
</section>
<p id="connection" class="connection">Connecting…</p>
<div id="notice" class="notice" role="status" aria-live="polite"></div>
<section id="repositories" aria-label="Repositories"><p class="muted">Loading repositories…</p></section>
<section class="jobs-section" aria-labelledby="operations-title">
	<h2 id="operations-title">Operations</h2>
	<div id="jobs"><p class="muted">No operations yet.</p></div>
</section>
</main>
<div id="modal" class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" hidden>
	<div class="modal-card">
		<div class="modal-header"><h2 id="modal-title"></h2><button type="button" id="modal-cancel">Close</button></div>
		<div id="modal-body"></div>
		<p id="modal-error" class="modal-error" role="alert" hidden></p>
		<div class="modal-actions"><button type="button" id="modal-confirm" class="primary">Confirm</button></div>
	</div>
</div>
${clientScript}
</body>
</html>`;
}
