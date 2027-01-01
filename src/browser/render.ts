/** Pure HTML renderers for the shared dashboard interface. */

import {
	dashboardCliBlockReason,
	escapeHtml,
	findingDetailRows,
	findingLabels,
	isSelectableFinding,
	jobStatusLabels,
	sectionLabels,
	statusLabels,
	versionSummaryParts,
	type DashboardSelection,
} from '../dashboardModel.js';
import {
	type DashboardCapabilities,
	type DashboardFinding,
	type DashboardJob,
	type DashboardProject,
	type DashboardReport,
	type DashboardRepository,
	type DashboardState,
} from '../dashboardTypes.js';
import {formatElapsed, formatEta} from './dom.js';
import {
	activityLabel,
	blockingProblemCount,
	blockingProblems,
	counts,
	formatTime,
	gitBlocker,
	gitReady,
	gitStatusTitle,
	problemSeverity,
	projectProblemsFor,
	projectStatus,
	repositoryHasProjectRows,
	repositoryOperationLogs,
	suggestedExclusionPath,
	updateBlockers,
	workingCopyCell,
} from './model.js';
import {selectedPayloads, selectableFindings, selectionKey, updateSelections, type SelectedFinding} from './selection.js';

export type DashboardRenderContext = {
	readonly capabilities: DashboardCapabilities;
	readonly state: DashboardState;
	readonly selected: ReadonlyMap<string, SelectedFinding>;
	readonly showLinked: boolean;
	readonly projectExpansion: ReadonlyMap<string, boolean>;
	readonly searchQuery: string;
	readonly activeJobs: readonly DashboardJob[];
};

export function esc(value: string | number): string {
	return escapeHtml(String(value));
}

function renderProblems(report: DashboardReport, repo: DashboardRepository, capabilities: DashboardCapabilities): string {
	const blocking = blockingProblems(report);
	const informational = (report.problems || []).filter((problem) => problemSeverity(problem) === 'info');
	const renderGroup = (problems: readonly DashboardReport['problems'][number][], open: boolean): string => {
		const groups = new Map<string, DashboardReport['problems'][number][]>();
		for (const problem of problems) {
			const firstLine = (problem.message || '').split('\n')[0] ?? '';
			const cause = firstLine.replace(/^(?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*: /i, '') || firstLine;
			const entries = groups.get(cause) ?? [];
			entries.push(problem);
			groups.set(cause, entries);
		}
		return [...groups]
			.map(([cause, entries], index) => {
				const detailKey = `problem:${repo.name}:${open ? 'blocking' : 'info'}:${String(index)}`;
				const items = entries
					.map((problem) => {
						const firstLine = (problem.message || '').split('\n')[0] || '';
						const match = /^((?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*): /i.exec(firstLine);
						const prefix = match ? (match[1] ?? '') : '';
						const subject = prefix
							? `<code>${esc(prefix)}</code> in <code>${esc(problem.project)}</code>`
							: `<code>${esc(problem.project)}</code>`;
						const suggestion = problem.suggestion ? `<p class="diagnostic-suggestion">${esc(problem.suggestion)}</p>` : '';
						const exclude =
							capabilities.manageExclusions && problem.project !== '.'
								? ` <button type="button" data-action="exclude" data-repository="${esc(repo.name)}" data-path="${esc(suggestedExclusionPath(problem.project))}">Review exclusion…</button>`
								: '';
						return `<li><div>${subject}${exclude}</div>${suggestion}</li>`;
					})
					.join('');
				return `<details class="problem-group" data-detail-key="${esc(detailKey)}"${open ? ' open' : ''}><summary data-detail-key="${esc(detailKey)}"><strong>${esc(cause)}</strong> · ${String(entries.length)} location${entries.length === 1 ? '' : 's'}</summary><ul>${items}</ul></details>`;
			})
			.join('');
	};
	const blockingHtml = blocking.length
		? `<section class="problems"><div class="problem-heading"><h4>Scan incomplete (${String(blocking.length)} blocking diagnostic${blocking.length === 1 ? '' : 's'})</h4>` +
			(capabilities.manageExclusions
				? `<button type="button" data-action="manage-exclusions" data-repository="${esc(repo.name)}">Manage exclusions</button>`
				: '') +
			'</div>' +
			'<p class="muted">Automatic updates are unavailable until these issues are resolved. Review each issue' +
			(capabilities.manageExclusions ? ', then exclude only unrelated fixture, template, or generated directories.' : '.') +
			'</p>' +
			renderGroup(blocking, blocking.length <= 8) +
			'</section>'
		: '';
	const infoKey = `discovery:${repo.name}`;
	const infoHtml = informational.length
		? `<details class="technical discovery-notes" data-detail-key="${esc(infoKey)}"><summary data-detail-key="${esc(infoKey)}">Discovery notes (${String(informational.length)})</summary>${renderGroup(informational, false)}</details>`
		: '';
	return blockingHtml + infoHtml;
}

function renderExcludeRules(repo: DashboardRepository, capabilities: DashboardCapabilities): string {
	const configured = repo.configuration?.excludes ?? [];
	const localRules = configured.filter((entry) => entry.origin === 'repository').map((entry) => entry.pattern);
	const originByRule = new Map<string, string>();
	for (const entry of configured) {
		originByRule.set(entry.pattern, entry.origin);
	}
	const rules = [
		...new Set([
			...(repo.excludeRules || []),
			...configured.filter((entry) => entry.origin === 'fleet-override').map((entry) => entry.pattern),
		]),
	];
	const globalRules = [
		...new Set([
			...(repo.globalExcludeRules || []),
			...configured.filter((entry) => entry.origin === 'global').map((entry) => entry.pattern),
		]),
	];
	const localHtml = localRules.length
		? '<ul>' +
			localRules.map((rule) => `<li><code>${esc(rule)}</code> <span class="scope-badge">Repository config</span></li>`).join('') +
			'</ul>'
		: '';
	if (!capabilities.manageExclusions && rules.length === 0 && globalRules.length === 0 && localRules.length === 0) {
		return '';
	}
	const repoHtml = rules.length
		? '<ul>' +
			rules
				.map((rule) => {
					const origin = originByRule.get(rule);
					const badge = origin === undefined ? 'Repository' : originLabel(origin);
					return (
						`<li><code>${esc(rule)}</code> <span class="scope-badge">${esc(badge)}</span> ` +
						(capabilities.manageExclusions
							? `<button type="button" data-action="edit-exclude" data-repository="${esc(repo.name)}" data-path="${esc(rule)}">Edit</button> ` +
								`<button type="button" data-action="remove-exclude" data-repository="${esc(repo.name)}" data-path="${esc(rule)}">Restore</button>`
							: '') +
						'</li>'
					);
				})
				.join('') +
			'</ul>'
		: capabilities.manageExclusions
			? '<p class="muted">No fleet repository-specific exclusions.</p>'
			: '';
	const globalHtml = globalRules.length
		? `<p class="muted">Global rules from the fleet scan configuration: ${globalRules.map((rule) => `<code>${esc(rule)}</code>`).join(' ')}.</p>`
		: '';
	return (
		'<section class="exclude-rules"><div class="problem-heading"><div><strong>Exclusions</strong><p class="muted">Excluded directories stay in the checkout and remain available during verification.</p></div>' +
		(capabilities.manageExclusions
			? `<button type="button" data-action="manage-exclusions" data-repository="${esc(repo.name)}">Manage exclusions</button>`
			: '') +
		'</div>' +
		localHtml +
		repoHtml +
		globalHtml +
		'</section>'
	);
}

function originLabel(origin: string): string {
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

function renderConfiguration(repo: DashboardRepository): string {
	const configuration = repo.configuration;
	if (!configuration) {
		return '';
	}
	const rows = [
		`<dt>Repository config</dt><dd>${configuration.localConfig ? `<code>${esc(configuration.localConfig)}</code>` : 'Not present'}</dd>`,
	];
	if (configuration.description) {
		rows.push(`<dt>Description</dt><dd>${esc(configuration.description)}</dd>`);
	}
	if (configuration.skip) {
		rows.push(
			`<dt>Skipped</dt><dd>${esc(configuration.skip.reason)} <span class="scope-badge">${esc(originLabel(configuration.skip.origin))}</span></dd>`,
		);
	}
	rows.push(
		`<dt>Discovery</dt><dd><code>${esc(configuration.discovery.value.mode)}</code> <span class="scope-badge">${esc(originLabel(configuration.discovery.origin))}</span></dd>`,
	);
	const verify = configuration.verify.command ? configuration.verify.command.map(esc).join(' ') : 'Not configured';
	rows.push(
		`<dt>Verification</dt><dd><code>${esc(verify)}</code> <span class="scope-badge">${esc(originLabel(configuration.verify.origin))}</span>` +
			(configuration.verifyIgnored
				? '<p class="muted">Repository verification commands are ignored until <code>repositories.trustRepositoryConfig</code> is enabled.</p>'
				: '') +
			'</dd>',
	);
	if (configuration.verifyByProject.length) {
		const projects = configuration.verifyByProject
			.map(
				(entry) =>
					`<code>${esc(entry.project)}</code>: <code>${esc(entry.command.join(' '))}</code> <span class="scope-badge">${esc(originLabel(entry.origin))}</span>`,
			)
			.join('<br>');
		rows.push(`<dt>Project verification</dt><dd>${projects}</dd>`);
	}
	if (configuration.defers.length) {
		const defers = configuration.defers
			.map(
				(entry) =>
					`<code>${esc(entry.rule.package)}</code>${entry.rule.project ? ` in <code>${esc(entry.rule.project)}</code>` : ''} to <code>${esc(entry.rule.to)}</code>: ${esc(entry.rule.reason)} <span class="scope-badge">${esc(originLabel(entry.origin))}</span>`,
			)
			.join('<br>');
		rows.push(`<dt>Deferrals</dt><dd>${defers}</dd>`);
	}
	if ((configuration.acknowledgements || []).length) {
		const acknowledgements = configuration.acknowledgements
			.map(
				(entry) =>
					`<code>${esc(entry.rule.package)}</code>${entry.rule.project ? ` in <code>${esc(entry.rule.project)}</code>` : ''} declared as <code>${esc(entry.rule.declared)}</code>: ${esc(entry.rule.reason)} <span class="scope-badge">${esc(originLabel(entry.origin))}</span>`,
			)
			.join('<br>');
		rows.push(`<dt>Acknowledgements</dt><dd>${acknowledgements}</dd>`);
	}
	const detailKey = `configuration:${repo.name}`;
	return `<details class="technical repository-configuration" data-detail-key="${esc(detailKey)}"><summary data-detail-key="${esc(detailKey)}">Effective configuration</summary><dl>${rows.join('')}</dl></details>`;
}

function gitStatusCell(repo: DashboardRepository): string {
	const git = repo.git;
	if (!git) {
		return '<span class="muted">—</span>';
	}
	const labels: string[] = [];
	if (git.staged > 0) {
		labels.push(`${String(git.staged)} staged`);
	}
	if (git.modified > 0) {
		labels.push(`${String(git.modified)} modified`);
	}
	if (git.untracked > 0) {
		labels.push(`${String(git.untracked)} untracked`);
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
			labels.push(`${String(git.ahead)} unpushed`);
		}
		if (git.behind > 0) {
			labels.push(`${String(git.behind)} behind`);
		}
	}
	if (labels.length === 0) {
		return `<span class="git-status git-status-clean" title="${esc(gitStatusTitle(git))}">Clean</span>`;
	}
	const tone = git.ready ? 'warn' : 'blocked';
	return `<span class="git-status git-status-${tone}" title="${esc(gitStatusTitle(git))}">${esc(labels.join(' · '))}</span>`;
}

function attentionCell(review: number, problems: number): string {
	const parts: string[] = [];
	if (review > 0) {
		parts.push(
			`<span class="attention-review" title="${String(review)} ${review === 1 ? 'dependency requires manual review' : 'dependencies require manual review'}">${String(review)} review</span>`,
		);
	}
	if (problems > 0) {
		parts.push(
			`<span class="attention-problem" title="${String(problems)} ${problems === 1 ? 'blocking problem' : 'blocking problems'}">${String(problems)} problem${problems === 1 ? '' : 's'}</span>`,
		);
	}
	return parts.length ? parts.join('<span class="attention-sep"> · </span>') : '<span class="muted">—</span>';
}

function releaseCell(repo: DashboardRepository): string {
	const release = repo.report?.latestRelease;
	if (!release) {
		return '<span class="muted">—</span>';
	}
	const version = `<a href="${esc(release.url)}" target="_blank" rel="noreferrer" title="${esc(release.tag)}">${esc(release.tag)}</a>`;
	if (release.commitsSince === null || release.commitsSince === undefined || release.commitsSince === 0) {
		return version;
	}
	const count = `+${String(release.commitsSince)}`;
	const label = `${String(release.commitsSince)} ${release.commitsSince === 1 ? 'commit' : 'commits'} since ${release.tag}`;
	const commits = release.compareUrl
		? `<a href="${esc(release.compareUrl)}" target="_blank" rel="noreferrer" title="${esc(label)}">${count}</a>`
		: `<span title="${esc(label)}">${count}</span>`;
	return `${version}<span class="release-commits">${commits}</span>`;
}

function branchCell(repo: DashboardRepository): string {
	const branch = repo.git?.branch || repo.report?.defaultBranch;
	return branch ? esc(branch) : '<span class="muted">—</span>';
}

function verificationHtml(project: DashboardProject | undefined): string {
	if (!project || project.status === 'unsupported') {
		return '';
	}
	const command = project.verify && project.verify.length ? project.verify.join(' ') : '';
	const source =
		project.verifySource === 'verify'
			? 'auto-detected from verify script'
			: project.verifySource === 'ci'
				? 'fallback auto-detected from ci script'
				: project.verifySource === 'configured'
					? 'configured explicitly'
					: '';
	const summary = command
		? `Verification: <code>${esc(command)}</code>${source ? ` · ${esc(source)}` : ''}`
		: 'Verification: not configured';
	const warning = project.verifyWarning
		? ` · ${esc(project.verifyWarning)}`
		: command
			? ''
			: ' · Add a "verify" script or configure verification to enable automatic updates.';
	return `<div class="verification${project.verifyWarning || !command ? ' warn' : ''}">${summary}${warning}</div>`;
}

function renderFinding(repo: DashboardRepository, finding: DashboardFinding, context: DashboardRenderContext): string {
	const report = repo.report;
	const capabilities = context.capabilities;
	const selectable = isSelectableFinding(finding) && gitReady(repo);
	const key = selectionKey(repo.name, finding.id, finding.target || null);
	const checked = context.selected.has(key) ? ' checked' : '';
	const selector = selectable
		? `<label class="select-box"><input type="checkbox" class="update-select" aria-label="Select ${esc(finding.package)} in ${esc(repo.name)}" data-repository="${esc(repo.name)}" data-id="${esc(finding.id)}"${checked}><span class="visually-hidden">Select</span></label>`
		: '<span class="not-selectable">—</span>';
	const versionParts = versionSummaryParts(finding);
	const versions = versionParts.primary + versionParts.secondary;
	const details = findingDetailRows(finding);
	const detailKey = `finding:${repo.name}:${finding.id}`;
	const detailHtml = `<details class="technical" data-detail-key="${esc(detailKey)}"><summary data-detail-key="${esc(detailKey)}">Details</summary><dl>${details.map((row) => `<dt>${esc(row[0])}</dt><dd><code>${esc(row[1])}</code></dd>`).join('')}</dl></details>`;
	const actions: string[] = [];
	const canUpdate = Boolean(
		capabilities.applyUpdates &&
		finding.status === 'update' &&
		repo.writable &&
		!repo.busy &&
		gitReady(repo) &&
		blockingProblemCount(report) === 0 &&
		finding.target,
	);
	let rowBlocker = '';
	if (capabilities.applyUpdates && finding.status === 'update' && !canUpdate) {
		const blockers = updateBlockers(repo, context.activeJobs);
		rowBlocker = blockers[0] || 'Automatic update is not available.';
		actions.push(`<button type="button" disabled title="${esc(rowBlocker)}">Update</button>`);
	} else if (canUpdate && finding.target) {
		actions.push(
			`<button type="button" class="primary" data-action="update-one" data-repository="${esc(repo.name)}" data-id="${esc(finding.id)}" data-target="${esc(finding.target)}">Update</button>`,
		);
	}
	const action =
		finding.status === 'update'
			? capabilities.applyUpdates
				? canUpdate
					? 'Ready'
					: 'Compatible'
				: findingLabels.update || 'Update'
			: findingLabels[finding.status] || finding.status;
	const showRowBlocker = capabilities.applyUpdates && rowBlocker && blockingProblemCount(report) === 0;
	return (
		'<tr>' +
		`<td class="select-cell">${selector}</td>` +
		`<th scope="row" class="package-cell">${esc(finding.package)}<small>${esc(sectionLabels[finding.section] || finding.section)}</small></th>` +
		`<td class="versions-cell">${versions}</td>` +
		`<td class="action-cell"><span class="action action-${esc(finding.status)}">${esc(action)}</span><p class="reason">${esc(finding.reason)}</p>` +
		(showRowBlocker ? `<p class="row-blocker">${esc(rowBlocker)}</p>` : '') +
		(actions.length ? `<div class="row-actions">${actions.join('')}</div>` : '') +
		`${detailHtml}</td></tr>`
	);
}

function renderLinkedToggle(report: DashboardReport, showLinked: boolean): string {
	const linkedCount = report.findings.filter((finding) => finding.status === 'linked').length;
	if (linkedCount === 0) {
		return '';
	}
	return `<label class="toggle-label linked-toggle"><input type="checkbox" class="show-linked-toggle"${showLinked ? ' checked' : ''}> <span>Show linked dependencies (${String(linkedCount)})</span></label>`;
}

function renderProjects(repo: DashboardRepository, context: DashboardRenderContext): string {
	const report = repo.report;
	if (!report) {
		return '';
	}
	const groups = new Map<string, DashboardFinding[]>();
	for (const project of report.projects) {
		groups.set(project.path, []);
	}
	for (const finding of report.findings) {
		const group = groups.get(finding.project) ?? [];
		group.push(finding);
		groups.set(finding.project, group);
	}
	if (groups.size === 0) {
		return '<p class="muted">No projects were discovered.</p>';
	}
	const showHeadings = groups.size > 1;
	return [...groups]
		.map(([path, allFindings]) => {
			const hiddenLinked = context.showLinked ? 0 : allFindings.filter((finding) => finding.status === 'linked').length;
			const findings = context.showLinked ? allFindings : allFindings.filter((finding) => finding.status !== 'linked');
			if (allFindings.length > 0 && findings.length === 0) {
				return '';
			}
			const project = report.projects.find((entry) => entry.path === path);
			const unsupported = project?.status === 'unsupported';
			const problems = project ? projectProblemsFor(report, project) : [];
			const details: string[] = [];
			if (project) {
				if (project.workspace !== null && project.workspace !== undefined) {
					details.push(`workspace root ${project.workspace}`);
				}
				details.push(
					project.lockfile
						? project.workspace === '.'
							? project.lockfile
							: `${project.workspace || path}/${project.lockfile}`
						: unsupported
							? 'not scanned'
							: 'no lockfile',
				);
			}
			const rows = findings.length
				? findings.map((finding) => renderFinding(repo, finding, context)).join('')
				: `<tr><td colspan="4" class="muted">${unsupported ? `Not scanned: ${esc(problems[0]?.message ?? 'No supported npm or pnpm configuration.')}` : 'No outdated dependencies.'}</td></tr>`;
			const heading = path === '.' ? 'Root project' : path;
			const linkedNote = hiddenLinked > 0 ? `<span class="muted"> · ${String(hiddenLinked)} linked hidden</span>` : '';
			const manager = project?.manager ?? 'no manager';
			const summary = `<span class="muted">${esc(`${manager} · ${details.join(' · ')}`)}</span>${linkedNote}${unsupported ? '' : verificationHtml(project)}`;
			const header = showHeadings
				? `<header class="project-header"><div><h4>${esc(heading)}</h4>${summary}</div></header>`
				: `<div class="project-meta">${summary}</div>`;
			const selector =
				selectableFindings(repo, context.capabilities).length > 0
					? `<label class="select-box" title="Select repository"><input type="checkbox" class="repo-select" aria-label="Select updates in ${esc(repo.name)}" data-repository="${esc(repo.name)}"><span class="visually-hidden">Select repository</span></label>`
					: '<span class="visually-hidden">Select</span>';
			return (
				`<section class="project" data-project="${esc(path)}">${header}` +
				`<div class="table-scroll"><table class="outdated"><thead><tr><th class="select-cell">${selector}</th><th>Package</th><th>Versions</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div></section>`
			);
		})
		.join('');
}

function renderDeferRules(repo: DashboardRepository): string {
	const localRules = repo.configuration ? repo.configuration.defers.filter((entry) => entry.origin === 'repository') : [];
	if (repo.deferRules.length === 0 && localRules.length === 0) {
		return '';
	}
	const items = repo.deferRules.map(
		(rule) =>
			`<li><code>${esc(rule.package)}</code>${rule.project ? ` in <code>${esc(rule.project)}</code>` : ''} deferred to <code>${esc(rule.to)}</code>: ${esc(rule.reason)}</li>`,
	);
	const configuredItems = localRules.map(
		(entry) =>
			`<li><code>${esc(entry.rule.package)}</code>${entry.rule.project ? ` in <code>${esc(entry.rule.project)}</code>` : ''} deferred to <code>${esc(entry.rule.to)}</code>: ${esc(entry.rule.reason)} <span class="scope-badge">Repository config</span></li>`,
	);
	return `<section class="defer-rules"><strong>Persistent defer rules</strong><ul>${configuredItems.concat(items).join('')}</ul></section>`;
}

function renderMetadata(repo: DashboardRepository): string {
	const report = repo.report;
	if (!report || !repo.url) {
		return '';
	}
	const rows = [
		`<dt>Branch</dt><dd>${esc(report.defaultBranch)}</dd>`,
		`<dt>Last push</dt><dd>${esc(formatTime(report.pushedAt))}</dd>`,
		`<dt>Checks</dt><dd>${esc(report.checks)}</dd>`,
	];
	if (report.latestRelease) {
		const commits = report.latestRelease.commitsSince;
		const count =
			commits === null || commits === undefined || commits === 0
				? ''
				: ` (${
						report.latestRelease.compareUrl
							? `<a href="${esc(report.latestRelease.compareUrl)}" target="_blank" rel="noreferrer">${String(commits)} ${commits === 1 ? 'commit' : 'commits'} since</a>`
							: `${String(commits)} ${commits === 1 ? 'commit' : 'commits'} since`
					})`;
		rows.push(
			`<dt>Latest release</dt><dd><a href="${esc(report.latestRelease.url)}" target="_blank" rel="noreferrer">${esc(report.latestRelease.tag)}</a>${count}</dd>`,
		);
	}
	if (report.deployment) {
		rows.push(
			`<dt>Deployment</dt><dd>${esc(`${report.deployment.environment}: ${report.deployment.state} (${formatTime(report.deployment.createdAt)})`)}</dd>`,
		);
	}
	const detailKey = `metadata:${repo.name}`;
	return `<details class="technical" data-detail-key="${esc(detailKey)}"><summary data-detail-key="${esc(detailKey)}">Repository metadata</summary><dl>${rows.join('')}</dl></details>`;
}

function workingCopyLabel(repo: DashboardRepository): string {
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

function repositoryStatusHtml(report: DashboardReport | null, status: string, activity: string, busy: boolean): string {
	if (!report) {
		return `<span class="status status-pending">${esc(activity || 'Not scanned')}</span>`;
	}
	const statusLabel = status === 'pending' ? 'pending' : statusLabels[status as keyof typeof statusLabels] || status;
	return (
		`<span class="status status-${esc(status)}">${esc(statusLabel)}</span>` +
		(busy && activity ? `<span class="status status-pending">${esc(activity)}</span>` : '')
	);
}

export function renderRepositoryRow(repo: DashboardRepository, context: DashboardRenderContext): string {
	const report = repo.report;
	const status = report ? report.status : 'pending';
	const activity = activityLabel(repo, context.activeJobs);
	const selectableCount = selectableFindings(repo, context.capabilities).length;
	const review = report ? report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length : 0;
	const updates = report ? report.totals.eligible : 0;
	const problems = report ? blockingProblemCount(report) : 0;
	const numberCell = (value: number): string => (value > 0 ? String(value) : '<span class="muted">—</span>');
	const tags = [...(repo.private ? ['private'] : []), ...(repo.archived ? ['archived'] : []), ...(repo.fork ? ['fork'] : [])];
	const tagHtml = tags.length
		? ` <span class="repo-tags">${tags.map((tag) => `<span class="tag">${esc(tag)}</span>`).join('')}</span>`
		: '';
	const rawSelectable = report ? report.findings.filter(isSelectableFinding).length : 0;
	const gitBlock = gitBlocker(repo);
	const selector =
		gitBlock && rawSelectable > 0
			? `<label class="select-box" title="${esc(gitBlock)}"><input type="checkbox" class="repo-select" disabled aria-label="Select updates in ${esc(repo.name)}" data-repository="${esc(repo.name)}"><span class="visually-hidden">Select</span></label>`
			: selectableCount > 0
				? `<label class="select-box"><input type="checkbox" class="repo-select" aria-label="Select updates in ${esc(repo.name)}" data-repository="${esc(repo.name)}"><span class="visually-hidden">Select</span></label>`
				: '<span class="muted">—</span>';
	const workingCopy = workingCopyCell(repo);
	const expanded = repositoryHasProjectRows(repo) && (context.projectExpansion.get(repo.name) ?? Boolean(context.searchQuery.trim()));
	const projectToggle = repositoryHasProjectRows(repo)
		? `<button type="button" class="project-toggle" data-action="toggle-projects" data-repository="${esc(repo.name)}" aria-expanded="${expanded ? 'true' : 'false'}" aria-label="${expanded ? 'Hide projects in ' : 'Show projects in '}${esc(repo.name)}" title="${expanded ? 'Hide projects' : 'Show projects'}"><span class="chevron" aria-hidden="true">▸</span></button>`
		: '';
	return (
		`<tr class="repository-row" data-repository="${esc(repo.name)}">` +
		`<td class="select-cell">${selector}</td>` +
		`<th scope="row" class="repo-cell"><button type="button" class="repo-open" data-action="details" data-repository="${esc(repo.name)}">${esc(repo.name)}</button>${projectToggle}${tagHtml}</th>` +
		`<td><div class="repo-status-cell">${repositoryStatusHtml(report, status, activity, repo.busy)}</div></td>` +
		`<td class="num-cell">${numberCell(updates)}</td>` +
		`<td class="num-cell attention-cell">${attentionCell(review, problems)}</td>` +
		`<td class="col-release release-cell">${releaseCell(repo)}</td>` +
		`<td class="col-branch">${branchCell(repo)}</td>` +
		`<td class="col-git git-cell">${gitStatusCell(repo)}</td>` +
		`<td class="col-ci">${report && report.checks !== 'none' ? esc(report.checks) : '<span class="muted">—</span>'}</td>` +
		`<td class="col-working-copy"><span class="wc-badge wc-${workingCopy.kind}" title="${esc(workingCopy.title)}">${esc(workingCopy.label)}</span></td></tr>`
	);
}

function renderProjectRow(repo: DashboardRepository, project: DashboardProject): string {
	const report = repo.report;
	const status = projectStatus(report, project);
	const findings = report ? report.findings.filter((finding) => finding.project === project.path) : [];
	const updates = findings.filter((finding) => finding.status === 'update').length;
	const review = findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length;
	const problems = projectProblemsFor(report, project).length;
	const numberCell = (value: number): string => (value > 0 ? String(value) : '<span class="muted">—</span>');
	const label = project.path === '.' ? 'Root project' : project.path;
	const projectProblem = projectProblemsFor(report, project)[0];
	const title = status === 'unsupported' ? (projectProblem?.message ?? 'No supported npm or pnpm configuration.') : '';
	return (
		`<tr class="project-row" data-repository="${esc(repo.name)}" data-project="${esc(project.path)}">` +
		'<td class="select-cell"><span class="muted">—</span></td>' +
		`<th scope="row" class="repo-cell project-cell"><button type="button" class="repo-open" data-action="details" data-repository="${esc(repo.name)}">${esc(label)}</button></th>` +
		`<td title="${esc(title)}">${repositoryStatusHtml(report, status, '', false)}</td>` +
		`<td class="num-cell">${numberCell(updates)}</td>` +
		`<td class="num-cell attention-cell">${attentionCell(review, problems)}</td>` +
		'<td class="col-release"><span class="muted">—</span></td>' +
		'<td class="col-branch"><span class="muted">—</span></td>' +
		'<td class="col-git"><span class="muted">—</span></td>' +
		'<td class="col-ci"><span class="muted">—</span></td>' +
		'<td class="col-working-copy"><span class="muted">—</span></td></tr>'
	);
}

export function projectRows(repo: DashboardRepository, context: DashboardRenderContext): string {
	if (!repositoryHasProjectRows(repo) || !(context.projectExpansion.get(repo.name) ?? Boolean(context.searchQuery.trim()))) {
		return '';
	}
	return repo.report?.projects.map((project) => renderProjectRow(repo, project)).join('') ?? '';
}

function payloadsForRepository(context: DashboardRenderContext, repoName: string): readonly DashboardSelection[] {
	return selectedPayloads(context.state, context.selected).filter((item) => item.repository === repoName);
}

export function renderRepository(repo: DashboardRepository, context: DashboardRenderContext): string {
	const report = repo.report;
	const status = report ? report.status : 'pending';
	const activity = activityLabel(repo, context.activeJobs);
	const capabilities = context.capabilities;
	const eligible = capabilities.applyUpdates ? updateSelections(context.state, capabilities, repo.name) : [];
	const blockers = capabilities.applyUpdates ? updateBlockers(repo, context.activeJobs) : [];
	const repoPayload = payloadsForRepository(context, repo.name);
	const repoCliBlocked = dashboardCliBlockReason(repoPayload) !== '';
	const canRefresh = report ? report.status !== 'skipped' || repo.configuration?.skip?.origin === 'repository' : true;
	const canUpdateRepo = Boolean(
		repo.writable && !repo.busy && gitReady(repo) && report && blockingProblemCount(report) === 0 && eligible.length > 0,
	);
	const canInspect = repo.localPath !== null && repo.localReady && report !== null && report.projects.length > 0 && !repo.busy;
	const meta = [
		report ? esc(report.defaultBranch) : '',
		workingCopyLabel(repo),
		...(repo.private ? ['private'] : []),
		...(repo.archived ? ['archived'] : []),
		...(repo.fork ? ['fork'] : []),
		...(report && report.checks !== 'none' ? [`CI ${esc(report.checks)}`] : []),
	].filter(Boolean);
	const blockingCount = report ? blockingProblemCount(report) : 0;
	const reviewCount = report
		? report.findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length
		: 0;
	const blockedCount = report ? report.findings.filter((finding) => finding.status === 'blocked').length : 0;
	const compatibleCount = report ? report.findings.filter((finding) => finding.status === 'update').length : 0;
	const readyCount = report && blockingCount === 0 && repo.writable && !repo.busy && gitReady(repo) ? compatibleCount : 0;
	const summaryMetrics = report
		? '<div class="repo-summary-metrics" aria-label="Repository dependency summary">' +
			(capabilities.applyUpdates
				? `<span><strong>${String(readyCount)}</strong><small>Ready</small></span>` +
					`<span><strong>${String(Math.max(0, compatibleCount - readyCount))}</strong><small>Compatible</small></span>`
				: `<span><strong>${String(compatibleCount)}</strong><small>Compatible updates</small></span>`) +
			`<span><strong>${String(reviewCount)}</strong><small>Review</small></span>` +
			`<span><strong>${String(blockedCount)}</strong><small>Waiting for compatibility</small></span>` +
			`<span><strong>${String(blockingCount)}</strong><small>Problems</small></span>` +
			'</div>'
		: '';
	const readiness = !capabilities.applyUpdates
		? ''
		: blockers.length
			? `<div class="repo-blockers"><strong>${compatibleCount > 0 ? 'Automatic updates temporarily unavailable' : 'Automatic updates unavailable'}</strong><ul>${blockers.map((blocker) => `<li>${esc(blocker)}</li>`).join('')}</ul></div>`
			: eligible.length > 0
				? `<div class="repo-ready">${String(eligible.length)} compatible update${eligible.length === 1 ? '' : 's'} ready to apply.</div>`
				: '';
	const warningKey = `warnings:${repo.name}`;
	const warnings =
		report && report.warnings.length
			? `<details class="technical" data-detail-key="${esc(warningKey)}"><summary data-detail-key="${esc(warningKey)}">Metadata warnings (${String(report.warnings.length)})</summary><ul>${report.warnings.map((warning) => `<li>${esc(warning)}</li>`).join('')}</ul></details>`
			: '';
	const updateTitle = canUpdateRepo ? '' : ` title="${esc(blockers[0] || 'No eligible automatic updates.')}"`;
	const urlLine = repo.url
		? `<p class="repo-url"><span class="muted">GitHub</span> <a href="${esc(repo.url)}" rel="noreferrer">${esc(repo.url)}</a><button type="button" class="copy-path" data-action="copy-path" data-path="${esc(repo.url)}" title="Copy GitHub URL" aria-label="Copy GitHub URL ${esc(repo.url)}">Copy URL</button></p>`
		: '';
	const pathLine = repo.localPath
		? `<p class="repo-path"><button type="button" class="copy-path" data-action="copy-path" data-path="${esc(repo.localPath)}" title="Copy path" aria-label="Copy path ${esc(repo.localPath)}"><code>${esc(repo.localPath)}</code></button></p>`
		: '';
	return (
		`<section class="repository-detail" data-repository="${esc(repo.name)}">` +
		`<div class="repo-detail-head"><div class="repo-heading">${repositoryStatusHtml(report, status, activity, repo.busy)}</div>` +
		`<span class="repo-counts">${esc(counts(repo))}</span></div>` +
		`<p class="repo-meta muted">${meta.join(' · ')}</p>` +
		urlLine +
		pathLine +
		'<div class="repo-toolbar"><div class="repo-links">' +
		(repo.writable
			? `<span class="muted${gitReady(repo) ? '' : ' git-warning'}">` +
				(gitReady(repo)
					? repo.localReady
						? 'Local updates enabled'
						: 'Working copy will be created on update'
					: 'Local updates blocked') +
				'</span>'
			: '<span class="muted">Read-only</span>') +
		(repo.scannedAt ? `<span class="muted">Scanned ${esc(formatTime(repo.scannedAt))}</span>` : '') +
		'</div><div class="repo-actions">' +
		(capabilities.refreshRepositories
			? `<button type="button" data-action="refresh" data-repository="${esc(repo.name)}"${!canRefresh || repo.busy ? ' disabled' : ''}>Refresh</button>`
			: '') +
		(capabilities.applyUpdates
			? `<button type="button" class="primary" data-action="update-repo" data-repository="${esc(repo.name)}"${!canUpdateRepo ? ' disabled' : ''}${updateTitle}>Update repository</button>`
			: '') +
		(capabilities.inspectChanges
			? `<button type="button" data-action="changes" data-repository="${esc(repo.name)}"${!canInspect ? ' disabled' : ''}>View changes</button>`
			: '') +
		(capabilities.copyPromptAndCommands
			? `<button type="button" data-action="copy-repo-ai" data-repository="${esc(repo.name)}"${repoPayload.length ? '' : ' disabled'}>Copy AI prompt</button>` +
				`<button type="button" data-action="copy-repo-cli" data-repository="${esc(repo.name)}"${repoPayload.length && !repoCliBlocked ? '' : ' disabled'}>Copy CLI commands (--apply: update, commit &amp; push)</button>`
			: '') +
		'</div></div>' +
		summaryMetrics +
		readiness +
		(report ? renderProblems(report, repo, capabilities) : '') +
		renderConfiguration(repo) +
		(report ? renderLinkedToggle(report, context.showLinked) : '') +
		renderProjects(repo, context) +
		renderExcludeRules(repo, capabilities) +
		renderDeferRules(repo) +
		warnings +
		renderMetadata(repo) +
		'</section>'
	);
}

export function renderRepositoryOperation(repo: DashboardRepository, jobs: readonly DashboardJob[]): string {
	const job = jobs.find(
		(candidate) =>
			candidate.repositoryNames.includes(repo.name) && !(candidate.kind === 'refresh' && candidate.label === 'Initial refresh'),
	);
	if (!job) {
		return '';
	}
	const active = job.status === 'queued' || job.status === 'running';
	const failures = job.result ? job.result.failures.filter((failure) => failure.repository === repo.name) : [];
	const changedFiles = job.result ? job.result.changedFiles.filter((file) => file.repository === repo.name) : [];
	const logs = repositoryOperationLogs(job, repo.name);
	const actions: string[] = [];
	if (active) {
		actions.push(`<button type="button" class="danger" data-action="cancel-job" data-job="${esc(job.id)}">Cancel</button>`);
	} else if (job.status === 'failed' || job.status === 'cancelled') {
		actions.push(`<button type="button" data-action="retry-job" data-job="${esc(job.id)}">Retry</button>`);
	}
	const progress = active
		? `<progress max="${String(Math.max(1, job.progress.total))}" value="${String(Math.min(job.progress.completed, Math.max(1, job.progress.total)))}" aria-label="Repository operation progress"></progress>`
		: '';
	const failureHtml = failures.length
		? `<ul class="repo-operation-failures">${failures.map((failure) => `<li><strong>Update failed</strong> ${formatFailureMessage(failure.message)}</li>`).join('')}</ul>`
		: '';
	const changedHtml = changedFiles.length
		? `<p class="repo-operation-changed">Changed: ${changedFiles.map((file) => `<code>${esc(file.path)}</code>`).join(' ')}</p>`
		: '';
	const logKey = `logs:${repo.name}:${job.id}`;
	const logsHtml = logs.length
		? `<details class="technical" data-detail-key="${esc(logKey)}"><summary data-detail-key="${esc(logKey)}">Operation logs (${String(logs.length)})</summary>` +
			`<div class="operation-log-toolbar"><button type="button" data-action="copy-logs" data-job="${esc(job.id)}" data-repository="${esc(repo.name)}">Copy logs</button></div>` +
			`<pre>${esc(logs.join('\n'))}</pre></details>`
		: '';
	const liveOutput = job.kind === 'update' && active ? logs.slice(-10) : [];
	const liveOutputHtml = liveOutput.length
		? `<pre class="operation-output" aria-label="Live command output">${esc(liveOutput.join('\n'))}</pre>`
		: '';
	return (
		`<section class="repository-operation operation-${esc(job.status)}" aria-label="Repository operation">` +
		`<div class="repo-operation-head"><span class="status status-${esc(job.status)}">${esc(jobStatusLabels[job.status] || job.status)}</span>` +
		`<strong>${esc(job.label)}</strong><div class="repo-operation-actions">${actions.join('')}</div></div>` +
		progress +
		liveOutputHtml +
		`<p class="repo-operation-message">${esc(job.message || jobStatusLabels[job.status] || job.status)}</p>` +
		failureHtml +
		changedHtml +
		logsHtml +
		'</section>'
	);
}

function formatFailureMessage(message: string): string {
	const lines = String(message || '').split('\n');
	const firstLine = lines.shift() || '';
	const detail = lines.join('\n').trim();
	return esc(firstLine) + (detail ? `<pre>${esc(detail)}</pre>` : '');
}

export function renderOperationProgress(jobs: readonly DashboardJob[], now: number): string {
	return jobs
		.map((job) => {
			const total = Math.max(1, job.progress.total || job.repositoryNames.length || 1);
			const completed = job.progress.completed || 0;
			const percent = Math.min(100, Math.round((completed / total) * 100));
			const activeNames = job.progress.active || [];
			const started = Date.parse(job.startedAt || job.createdAt) || now;
			const elapsed = now - started;
			const liveOutput = job.kind === 'update' && Array.isArray(job.logs) ? job.logs.slice(-10) : [];
			const detail = liveOutput.length
				? `<pre class="operation-output" aria-label="Live command output">${esc(liveOutput.join('\n'))}</pre>`
				: `<p>${activeNames.length && job.kind === 'refresh' ? `Currently scanning: ${esc(activeNames.join(', '))}` : esc(job.message || jobStatusLabels[job.status] || job.status)}</p>`;
			const detailKey = `operation:${job.id}`;
			return (
				'<div class="operation-row">' +
				`<div class="operation-head"><div class="operation-title"><strong>${esc(job.label)}</strong><span class="status status-${esc(job.status)}">${esc(jobStatusLabels[job.status] || job.status)}</span></div>` +
				`<progress max="${String(total)}" value="${String(Math.min(completed, total))}" aria-label="${esc(job.label)} progress"></progress>` +
				'<div class="operation-meta">' +
				`<span class="muted">${String(completed)} / ${String(total)} repositories · ${String(percent)}%</span>` +
				`<span class="muted">Elapsed <span class="elapsed" data-started="${String(started)}">${esc(formatElapsed(elapsed))}</span></span>` +
				`<span class="muted">ETA <span class="eta" data-started="${String(started)}" data-completed="${String(completed)}" data-total="${String(total)}">${esc(formatEta(elapsed, completed, total))}</span></span>` +
				'</div>' +
				`<button type="button" class="danger" data-action="cancel-job" data-job="${esc(job.id)}">Cancel</button></div>` +
				`<details class="operation-details" data-detail-key="${esc(detailKey)}"><summary data-detail-key="${esc(detailKey)}">Details</summary>` +
				detail +
				'</details>' +
				'</div>'
			);
		})
		.join('');
}

export function renderSortHeader(label: string, key: string, className: string, sortKey: string, direction: 'asc' | 'desc'): string {
	const active = sortKey === key;
	const ariaSort = active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none';
	const indicator = active ? (direction === 'asc' ? '↑' : '↓') : '';
	return (
		`<th scope="col"${className ? ` class="${className}"` : ''} aria-sort="${ariaSort}">` +
		`<button type="button" class="sort-button" data-action="sort" data-sort="${esc(key)}">` +
		`${esc(label)}<span class="sort-indicator" aria-hidden="true">${indicator}</span></button></th>`
	);
}

export function renderTableHeader(sortKey: string, direction: 'asc' | 'desc'): string {
	return (
		'<tr><th class="select-cell"><span class="visually-hidden">Select</span></th>' +
		renderSortHeader('Repository / Project', 'name', '', sortKey, direction) +
		renderSortHeader('Status', 'status', '', sortKey, direction) +
		renderSortHeader('Updates', 'updates', 'num-cell', sortKey, direction) +
		renderSortHeader('Attention', 'attention', 'num-cell attention-cell', sortKey, direction) +
		renderSortHeader('Release', 'release', 'col-release', sortKey, direction) +
		renderSortHeader('Branch', 'branch', 'col-branch', sortKey, direction) +
		renderSortHeader('Git status', 'git', 'col-git', sortKey, direction) +
		renderSortHeader('CI', 'ci', 'col-ci', sortKey, direction) +
		renderSortHeader('Working copy', 'workingCopy', 'col-working-copy', sortKey, direction) +
		'</tr>'
	);
}
