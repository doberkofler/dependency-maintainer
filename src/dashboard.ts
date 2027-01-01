import {basename} from 'node:path';

import {repositoryStatus, type FleetProject, type FleetReport, type FleetRepository, type FleetStatus} from './fleet.js';
import {blockingProblems, type Problem, type Section} from './project.js';
import {type Finding, type Report} from './scan.js';
import {type WorkingCopyKind} from './workingCopy.js';

export type DashboardSelection = {
	readonly repository: string;
	readonly repositoryUrl: string;
	readonly localPath: string | null;
	readonly localKind?: WorkingCopyKind;
	readonly localReady?: boolean;
	readonly cloneUrl?: string;
	readonly branch?: string;
	readonly project: string;
	readonly manager: string | null;
	readonly workspace: string | null;
	readonly lockfile: string | null;
	readonly verification: readonly string[];
	readonly package: string;
	readonly section: Section;
	readonly declared: string;
	readonly current: string | null;
	readonly latest: string | null;
	readonly target: string | null;
	readonly status: 'update' | 'manual';
	readonly reason: string;
	readonly id: string;
	readonly line: string;
	readonly cliEligible: boolean;
};

function escapeHtml(text: string): string {
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function shellQuote(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

const statusLabels: Record<FleetStatus, string> = {
	updates: 'Updates available',
	review: 'Needs review',
	clean: 'Up to date',
	unsupported: 'No npm/pnpm project',
	skipped: 'Skipped',
	error: 'Scan incomplete',
};

const findingLabels: Record<Finding['status'], string> = {
	update: 'Update',
	manual: 'Review',
	blocked: 'Waiting for compatibility',
	deferred: 'Deferred',
	linked: 'Linked',
	unsupported: 'Unsupported',
	acknowledged: 'Acknowledged',
};

const sectionLabels: Record<Section, string> = {
	dependencies: 'Prod',
	devDependencies: 'Dev',
	optionalDependencies: 'Optional',
	peerDependencies: 'Peer',
};

function timestamp(value: string): string {
	return `${value.replace('T', ' ').slice(0, 16)} UTC`;
}

function shortDate(value: string | null): string {
	return value === null ? '—' : value.slice(0, 10);
}

function isSelectable(finding: Finding): finding is Finding & {readonly status: 'update' | 'manual'} {
	return finding.status === 'update' || finding.status === 'manual';
}

function findingLine(finding: Finding): string {
	const versions = [
		`declared ${finding.declared}`,
		`locked ${finding.current ?? 'unknown'}`,
		`latest ${finding.latest ?? 'unknown'}`,
		...(finding.target === undefined ? [] : [`target ${finding.target}`]),
	].join(', ');
	return `- ${finding.package} (${sectionLabels[finding.section]}): ${versions}. ${finding.reason}`;
}

function projectLockfile(project: FleetProject): string | null {
	if (project.lockfile === null) {
		return null;
	}
	return project.workspace === '.' || project.workspace === null ? project.lockfile : `${project.workspace}/${project.lockfile}`;
}

function verificationLines(project: FleetProject | undefined): string[] {
	const [first, ...rest] = project?.verify ?? [];
	const lines = first !== undefined ? [`- ${shellQuote(first)}${rest.map((argument) => ` ${shellQuote(argument)}`).join('')}`] : [];
	if (project?.verifyWarning) {
		lines.push(`- Warning: ${project.verifyWarning}`);
	}
	if (lines.length > 0) {
		return lines;
	}
	return [
		'- Run the project’s configured checks. Local dependency-maintainer updates require a verification command in dependency-maintainer.config.json.',
	];
}

function selectionPayload(
	repository: FleetRepository,
	project: FleetProject | undefined,
	finding: Finding & {readonly status: 'update' | 'manual'},
	line: string,
): DashboardSelection {
	const cloneUrl = repository.cloneUrl ?? (repository.url === '' ? undefined : `${repository.url.replace(/\/$/u, '')}.git`);
	return {
		repository: repository.name,
		repositoryUrl: repository.url,
		localPath: repository.localPath,
		...(repository.localKind === undefined ? {} : {localKind: repository.localKind}),
		localReady: repository.localReady ?? repository.localPath !== null,
		...(cloneUrl === undefined ? {} : {cloneUrl}),
		...(repository.defaultBranch === '' ? {} : {branch: repository.defaultBranch}),
		project: finding.project,
		manager: project?.manager ?? null,
		workspace: project?.workspace ?? null,
		lockfile: project === undefined ? null : projectLockfile(project),
		verification: verificationLines(project),
		package: finding.package,
		section: finding.section,
		declared: finding.declared,
		current: finding.current ?? null,
		latest: finding.latest ?? null,
		target: finding.target ?? null,
		status: finding.status,
		reason: finding.reason,
		id: finding.id,
		line,
		cliEligible: finding.status === 'update' && repository.localPath !== null,
	};
}

/**
 * Builds an agent-ready prompt for a selected set of dashboard findings.
 *
 * Kept self-contained so the generated browser script can use the same
 * implementation without duplicating prompt formatting.
 */
export function dashboardPrompt(selected: readonly DashboardSelection[]): string {
	const repositories = new Map<
		string,
		{
			url: string;
			localPath: string | null;
			localKind: WorkingCopyKind | undefined;
			localReady: boolean | undefined;
			projects: Map<string, DashboardSelection[]>;
		}
	>();
	for (const item of selected) {
		let repository = repositories.get(item.repository);
		if (!repository) {
			repository = {
				url: item.repositoryUrl,
				localPath: item.localPath,
				localKind: item.localKind,
				localReady: item.localReady,
				projects: new Map(),
			};
			repositories.set(item.repository, repository);
		}
		const project = repository.projects.get(item.project) ?? [];
		project.push(item);
		repository.projects.set(item.project, project);
	}
	const lines = [
		'Work in the local checkouts of the repositories below.',
		'Apply only the selected dependency updates. Use each project’s package manager and change declarations only when needed.',
		'Treat updates waiting for compatibility or unsupported updates as warnings; review them and continue with the other selected updates when one is waiting for compatibility.',
		'For each changed project, run local verification once after its updates and report the result.',
	];
	for (const [name, repository] of repositories) {
		lines.push('', `Repository: ${name}${repository.url === '' ? '' : ` (${repository.url})`}`);
		if (repository.localPath === null) {
			lines.push('Working directory: not configured; locate the local checkout before editing.');
		} else {
			lines.push(`Working directory: ${repository.localPath}`);
			if (repository.localKind === 'managed' && repository.localReady === false) {
				lines.push('Working copy: managed by dependency-maintainer; clone the repository into that directory if it does not exist.');
			}
		}
		for (const [path, items] of repository.projects) {
			const first = items[0];
			if (!first) {
				continue;
			}
			const manager = first.manager ?? 'unknown package manager';
			const workspace = first.workspace ?? path;
			lines.push('', `Project: ${path} (${manager}; workspace root ${workspace})`);
			lines.push(`Lockfile: ${first.lockfile ?? 'none detected'}`);
			const targets = items.filter((item) => item.status === 'update');
			const manual = items.filter((item) => item.status === 'manual');
			if (targets.length > 0) {
				lines.push('Update these targets:', ...targets.map((item) => item.line));
			}
			if (manual.length > 0) {
				lines.push('Handle these targets with manual review:', ...manual.map((item) => item.line));
			}
			lines.push('Local verification:', ...first.verification);
		}
	}
	lines.push('', 'Preserve unrelated edits. Do not commit unless requested; report changed files, checks, and blockers.');
	return lines.join('\n');
}

/**
 * Builds one dependency-maintainer update command per selected local repository.
 *
 * Returns null when any selected finding cannot be applied by the CLI.
 */
export function dashboardCommands(selected: readonly DashboardSelection[]): string | null {
	if (selected.length === 0) {
		return null;
	}
	type CommandGroup = {
		readonly ids: Set<string>;
		readonly prepare: {readonly path: string; readonly cloneUrl: string; readonly branch: string | undefined} | null;
	};
	const groups = new Map<string, CommandGroup>();
	for (const item of selected) {
		if (!item.cliEligible || item.localPath === null || item.status !== 'update') {
			return null;
		}
		const existing = groups.get(item.localPath);
		const prepare =
			item.localKind === 'managed' && item.localReady === false
				? {path: item.localPath, cloneUrl: item.cloneUrl ?? `${item.repositoryUrl.replace(/\/$/u, '')}.git`, branch: item.branch}
				: null;
		if (existing === undefined) {
			groups.set(item.localPath, {ids: new Set([item.id]), prepare});
		} else {
			existing.ids.add(item.id);
		}
	}
	const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
	const lines: string[] = [];
	for (const [path, group] of groups) {
		const update = ['dependency-maintainer', 'update', '--root', quote(path), ...[...group.ids].map(quote), '--apply'].join(' ');
		if (group.prepare === null) {
			lines.push(update);
			continue;
		}
		const separator = Math.max(group.prepare.path.lastIndexOf('/'), group.prepare.path.lastIndexOf('\\'));
		const parent = separator <= 0 ? group.prepare.path.slice(0, separator + 1) || '.' : group.prepare.path.slice(0, separator);
		const branch = group.prepare.branch ? ` --branch ${quote(group.prepare.branch)}` : '';
		const clone = `git clone --single-branch${branch} ${quote(group.prepare.cloneUrl)} ${quote(group.prepare.path)}`;
		lines.push(`mkdir -p ${quote(parent)} && (test -d ${quote(`${group.prepare.path}/.git`)} || ${clone}) && ${update}`);
	}
	return lines.join('\n');
}

/**
 * Explains why the selected findings cannot be copied as CLI commands.
 *
 * Kept self-contained for reuse by the self-contained browser dashboard.
 */
export function dashboardCliBlockReason(selected: readonly DashboardSelection[]): string {
	if (selected.length === 0) {
		return 'Select updates to generate an AI prompt or CLI commands.';
	}
	const manual = [...new Set(selected.filter((item) => item.status !== 'update' || !item.cliEligible).map((item) => item.package))];
	if (manual.length > 0) {
		return `CLI copy is unavailable while these updates require manual review: ${manual.join(', ')}. Copy an AI prompt instead, or select only updates with the Update action.`;
	}
	const missing = [...new Set(selected.filter((item) => item.localPath === null).map((item) => item.repository))];
	if (missing.length > 0) {
		return `CLI copy is unavailable because these repositories have no working copy: ${missing.join(', ')}.`;
	}
	return '';
}

const browserScript = `<script>
{
	const dashboardPrompt = ${dashboardPrompt.toString()};
	const dashboardCommands = ${dashboardCommands.toString()};
	const dashboardCliBlockReason = ${dashboardCliBlockReason.toString()};
	const selects = [...document.querySelectorAll('.update-select')];
	const repositorySelects = [...document.querySelectorAll('.repository-select')];
	const repoCopyButtons = [...document.querySelectorAll('[data-copy-repository]')];
	const selectAll = document.querySelector('#select-all-updates');
	const selectCompatible = document.querySelector('#select-cli-compatible');
	const count = document.querySelector('#selection-count');
	const hint = document.querySelector('#selection-hint');
	const copyPrompt = document.querySelector('#copy-ai-prompt');
	const copyCommands = document.querySelector('#copy-cli-commands');
	const onlyProblems = document.querySelector('#only-problems');
	const search = document.querySelector('#repo-search');
	const repositories = [...document.querySelectorAll('.repository')];
	const selected = () => selects.filter((input) => input.checked).map((input) => JSON.parse(input.dataset.payload));
	const visibleSelects = () =>
		selects.filter((input) => {
			const repository = input.closest('.repository');
			return repository !== null && !repository.hidden;
		});

	function syncSelection() {
		for (const select of repositorySelects) {
			const inputs = [...select.closest('.repository').querySelectorAll('.update-select')];
			const checked = inputs.filter((input) => input.checked).length;
			select.checked = checked > 0 && checked === inputs.length;
			select.indeterminate = checked > 0 && checked < inputs.length;
		}
		const active = selects.filter((input) => input.checked);
		const visible = visibleSelects();
		const activeVisible = visible.filter((input) => input.checked);
		if (selectAll) {
			selectAll.checked = visible.length > 0 && activeVisible.length === visible.length;
			selectAll.indeterminate = activeVisible.length > 0 && activeVisible.length < visible.length;
			selectAll.disabled = !visible.length;
		}
		if (count) {
			count.textContent = active.length + ' of ' + selects.length + ' selected';
		}
		const payload = selected();
		const blockedReason = dashboardCliBlockReason(payload);
		if (selectCompatible) {
			selectCompatible.disabled = !visible.some((input) => {
				const item = JSON.parse(input.dataset.payload);
				return item.status === 'update' && item.cliEligible && item.localPath !== null;
			});
		}
		if (copyPrompt) {
			copyPrompt.disabled = !payload.length;
		}
		if (copyCommands) {
			copyCommands.disabled = !payload.length || blockedReason !== '';
		}
		for (const button of repoCopyButtons) {
			const repositoryPayload = payload.filter((item) => item.repository === button.dataset.repository);
			const repositoryBlocked = dashboardCliBlockReason(repositoryPayload);
			button.disabled = !repositoryPayload.length || (button.dataset.copyKind === 'cli' && repositoryBlocked !== '');
		}
		if (hint) {
			hint.textContent = blockedReason;
		}
	}

	function applyFilters() {
		const query = (search?.value ?? '').trim().toLowerCase();
		for (const repository of repositories) {
			const attention = onlyProblems?.checked ? repository.dataset.attention === 'true' : true;
			const matches = query.length === 0 || (repository.dataset.search ?? '').includes(query);
			repository.hidden = !attention || !matches;
			if (repository.hidden) {
				for (const input of repository.querySelectorAll('.update-select')) {
					input.checked = false;
				}
			}
		}
	}

	function onFilterChange() {
		applyFilters();
		syncSelection();
	}

	async function copyText(text) {
		try {
			await navigator.clipboard.writeText(text);
			return true;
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
			return copied;
		}
	}

	async function copySelection(button, textFor) {
		if (!button || button.disabled) {
			return;
		}
		const text = textFor();
		if (!text) {
			return;
		}
		if (hint) {
			hint.textContent = '';
		}
		if (await copyText(text)) {
			button.textContent = 'Copied!';
			clearTimeout(button.feedbackTimer);
			button.feedbackTimer = setTimeout(() => {
				button.textContent = button.dataset.label;
			}, 1500);
		} else if (hint) {
			hint.textContent = 'Clipboard unavailable.';
		}
	}

	selectAll?.addEventListener('change', () => {
		for (const input of visibleSelects()) {
			input.checked = selectAll.checked;
		}
		syncSelection();
	});
	selectCompatible?.addEventListener('click', () => {
		for (const input of visibleSelects()) {
			const item = JSON.parse(input.dataset.payload);
			input.checked = item.status === 'update' && item.cliEligible && item.localPath !== null;
		}
		syncSelection();
	});
	for (const select of repositorySelects) {
		select.addEventListener('change', () => {
			for (const input of select.closest('.repository').querySelectorAll('.update-select')) {
				input.checked = select.checked;
			}
			syncSelection();
		});
	}
	for (const input of selects) {
		input.addEventListener('change', syncSelection);
	}
	copyPrompt?.addEventListener('click', () => copySelection(copyPrompt, () => dashboardPrompt(selected())));
	copyCommands?.addEventListener('click', () => copySelection(copyCommands, () => dashboardCommands(selected())));
	for (const button of repoCopyButtons) {
		button.addEventListener('click', () => {
			const repositoryPayload = selected().filter((item) => item.repository === button.dataset.repository);
			copySelection(button, () => (button.dataset.copyKind === 'ai' ? dashboardPrompt(repositoryPayload) : dashboardCommands(repositoryPayload)));
		});
	}
	onlyProblems?.addEventListener('change', onFilterChange);
	search?.addEventListener('input', onFilterChange);
	applyFilters();
	syncSelection();
}
</script>`;

function dashboardTotals(report: FleetReport): {updates: number; review: number; blocked: number; errors: number} {
	const findings = report.repositories.flatMap((repository) => repository.findings);
	return {
		updates: findings.filter(({status}) => status === 'update').length,
		review: findings.filter(({status}) => status === 'manual' || status === 'unsupported').length,
		blocked: findings.filter(({status}) => status === 'blocked').length,
		errors: report.repositories.filter(({status}) => status === 'error').length,
	};
}

function countBadge(label: string, value: number): string {
	return `<span class="metric"><span class="metric-label">${escapeHtml(label)}</span><strong class="metric-count">${value}</strong></span>`;
}

function repositoryMeta(repository: FleetRepository): string {
	const facts = [
		escapeHtml(repository.defaultBranch),
		`pushed ${shortDate(repository.pushedAt)}`,
		...(repository.latestRelease === null
			? []
			: [`release <a href="${escapeHtml(repository.latestRelease.url)}">${escapeHtml(repository.latestRelease.tag)}</a>`]),
		`CI ${escapeHtml(repository.checks)}`,
		...(repository.deployment === null
			? []
			: [
					`${escapeHtml(repository.deployment.environment)}: ${escapeHtml(repository.deployment.state)} (${shortDate(repository.deployment.createdAt)})`,
				]),
	];
	return `<details class="technical"><summary>Repository metadata</summary><dl><dt>Branch</dt><dd>${facts[0]}</dd><dt>Last push</dt><dd>${facts[1]}</dd>${repository.latestRelease === null ? '' : `<dt>Latest release</dt><dd>${facts[2]}</dd>`}<dt>Checks</dt><dd>${escapeHtml(repository.checks)}</dd>${repository.deployment === null ? '' : `<dt>Deployment</dt><dd>${escapeHtml(repository.deployment.environment)}: ${escapeHtml(repository.deployment.state)} (${shortDate(repository.deployment.createdAt)})</dd>`}</dl></details>`;
}

function findingDetails(finding: Finding): string {
	const rows = [
		['Finding ID', finding.id],
		['Declared', finding.declared],
		['Locked', finding.current ?? '—'],
		['Latest', finding.latest ?? '—'],
		...(finding.target === undefined ? [] : [[finding.status === 'update' ? 'Target' : 'Candidate', finding.target]]),
		...(finding.replacement === undefined ? [] : [['Replacement', finding.replacement]]),
	];
	return `<details class="technical"><summary>Details</summary><dl>${rows
		.map(([label, value]) => `<dt>${escapeHtml(label ?? '')}</dt><dd><code>${escapeHtml(value ?? '—')}</code></dd>`)
		.join('')}</dl></details>`;
}

function versionSummary(finding: Finding): string {
	if (finding.current === undefined && finding.latest === undefined) {
		return escapeHtml(finding.declared);
	}
	const current = finding.current ?? '—';
	const latest = finding.latest ?? '—';
	const updateTarget = finding.status === 'update' && finding.target !== undefined ? finding.target : undefined;
	const destination = updateTarget ?? latest;
	const secondary = updateTarget
		? finding.latest !== undefined && finding.latest !== updateTarget
			? `<span class="candidate">latest ${escapeHtml(finding.latest)}</span>`
			: ''
		: finding.target !== undefined && finding.target !== finding.latest
			? `<span class="candidate">candidate ${escapeHtml(finding.target)}</span>`
			: '';
	return `<span class="version">${escapeHtml(current)} → ${escapeHtml(destination)}</span>${secondary}`;
}

function findingRow(finding: Finding, payload: DashboardSelection | undefined): string {
	const selector =
		payload === undefined
			? '<span class="not-selectable">—</span>'
			: `<label class="select-box"><input type="checkbox" class="update-select" aria-label="Select ${escapeHtml(finding.package)} update in ${escapeHtml(finding.project)}" data-payload="${escapeHtml(JSON.stringify(payload))}"><span class="visually-hidden">Select</span></label>`;
	const action = findingLabels[finding.status];
	return `<tr${payload === undefined ? '' : ' class="selectable"'}>
		<td class="select-cell">${selector}</td>
		<th scope="row" class="package-cell">${escapeHtml(finding.package)}<small>${escapeHtml(sectionLabels[finding.section])} · ${escapeHtml(finding.project)}</small></th>
		<td class="versions-cell">${versionSummary(finding)}</td>
		<td class="action-cell"><span class="action action-${escapeHtml(finding.status)}">${escapeHtml(action)}</span><p class="reason">${escapeHtml(finding.reason)}</p>${findingDetails(finding)}</td>
	</tr>`;
}

function projectProblems(repository: FleetRepository, project: FleetProject): readonly Problem[] {
	return blockingProblems(repository.problems).filter(
		(item) => item.project === project.path || (project.workspace !== null && item.project === project.workspace),
	);
}

function projectFindings(
	repository: FleetRepository,
	project: FleetProject | undefined,
	path: string,
	findings: readonly Finding[],
	showHeading: boolean,
): string {
	const unsupported = project?.status === 'unsupported';
	const rows = findings.map((finding) => {
		if (!isSelectable(finding)) {
			return findingRow(finding, undefined);
		}
		return findingRow(finding, selectionPayload(repository, project, finding, findingLine(finding)));
	});
	if (rows.length === 0) {
		const problems = project === undefined ? [] : projectProblems(repository, project);
		const message = unsupported
			? (problems[0]?.message ?? 'Project has no supported npm or pnpm configuration.')
			: 'No outdated dependencies.';
		rows.push(`<tr><td colspan="4" class="muted">${unsupported ? `Not scanned: ${escapeHtml(message)}` : escapeHtml(message)}</td></tr>`);
	}
	const manager = project === undefined ? 'unknown' : project.manager === null ? 'no manager' : project.manager;
	const details = [
		project?.workspace !== null && project?.workspace !== undefined ? `workspace root ${project.workspace}` : null,
		project?.lockfile ? projectLockfile(project) : unsupported ? 'not scanned' : 'no lockfile',
	]
		.filter((value): value is string => value !== null)
		.join(' · ');
	const heading = path === '.' ? 'Root project' : path;
	const verification =
		!project || unsupported
			? ''
			: [
					project.verify ? `Verification: ${project.verify.join(' ')}` : 'Verification: not configured',
					...(project.verifyWarning ? [project.verifyWarning] : []),
				].join(' · ');
	const summary = `<span class="muted">${escapeHtml(manager)} · ${escapeHtml(details)}</span>${verification ? `<div class="muted">${escapeHtml(verification)}</div>` : ''}`;
	const header = showHeading
		? `<header class="project-header"><div><h4>${escapeHtml(heading)}</h4>${summary}</div></header>`
		: `<div class="project-meta">${summary}</div>`;
	return `<section class="project" data-project="${escapeHtml(path)}">
		${header}
		<div class="table-scroll"><table class="outdated"><thead><tr><th class="select-cell"><span class="visually-hidden">Select</span></th><th>Package</th><th>Versions</th><th>Action</th></tr></thead><tbody>${rows.join('\n')}</tbody></table></div>
	</section>`;
}

function repositoryProblems(repository: FleetRepository): string {
	const blocking = blockingProblems(repository.problems);
	const informational = repository.problems.filter((problem) => problem.severity === 'info');
	const blockingHtml =
		blocking.length === 0
			? ''
			: `<section class="problems"><h4>Scan problems (${blocking.length})</h4><ul>${blocking
					.map(
						({project, message, suggestion}) =>
							`<li><strong>${escapeHtml(project)}</strong>: ${escapeHtml(message)}${suggestion ? `<div class="muted">${escapeHtml(suggestion)}</div>` : ''}</li>`,
					)
					.join('')}</ul></section>`;
	const infoHtml =
		informational.length === 0
			? ''
			: `<details class="technical"><summary>Discovery notes (${informational.length})</summary><ul>${informational
					.map(({project, message}) => `<li><strong>${escapeHtml(project)}</strong>: ${escapeHtml(message)}</li>`)
					.join('')}</ul></details>`;
	return blockingHtml + infoHtml;
}

function repositoryWarnings(repository: FleetRepository): string {
	if (repository.warnings.length === 0) {
		return '';
	}
	return `<details class="technical"><summary>Metadata warnings (${repository.warnings.length})</summary><ul>${repository.warnings
		.map((warning) => `<li>${escapeHtml(warning)}</li>`)
		.join('')}</ul></details>`;
}

function workingCopySummary(repository: FleetRepository): string {
	if (repository.localPath === null) {
		return '<span class="muted">No working copy available</span>';
	}
	const code = `<code>${escapeHtml(repository.localPath)}</code>`;
	if (repository.localKind === 'managed') {
		return repository.localReady === false
			? `<span class="muted">Managed working copy (created on first update): ${code}</span>`
			: `<span class="muted">Managed working copy: ${code}</span>`;
	}
	if (repository.localKind === 'duplicate') {
		const candidates = (repository.localCandidates ?? [repository.localPath]).map((path) => `<code>${escapeHtml(path)}</code>`).join(', ');
		return `<span class="muted">Duplicate local working copies: ${candidates}</span>`;
	}
	if (repository.localKind === 'discovered') {
		return `<span class="muted">Discovered working copy: ${code}</span>`;
	}
	if (repository.localKind === 'configured' && repository.localReady === false) {
		return `<span class="muted">Configured working copy missing: ${code}</span>`;
	}
	return `<span class="muted">Local path: ${code}</span>`;
}

function repositoryCard(repository: FleetRepository): string {
	const groups = new Map<string, Finding[]>();
	for (const finding of repository.findings) {
		const group = groups.get(finding.project) ?? [];
		group.push(finding);
		groups.set(finding.project, group);
	}
	const paths = new Set([...repository.projects.map((project) => project.path), ...groups.keys()]);
	const showProjectHeadings = paths.size > 1 || repository.projects.length > 1;
	const projects = [...paths].map((path) =>
		projectFindings(
			repository,
			repository.projects.find((project) => project.path === path),
			path,
			groups.get(path) ?? [],
			showProjectHeadings,
		),
	);
	const selectable = repository.findings.filter(isSelectable).length;
	const review = repository.findings.filter(({status}) => status === 'manual' || status === 'unsupported').length;
	const blocked = repository.findings.filter(({status}) => status === 'blocked').length;
	const deferred = repository.findings.filter(({status}) => status === 'deferred').length;
	const counts = [
		repository.totals.eligible > 0 ? `${repository.totals.eligible} update${repository.totals.eligible === 1 ? '' : 's'}` : null,
		review > 0 ? `${review} review${review === 1 ? '' : 's'}` : null,
		blocked > 0 ? `${blocked} waiting for compatibility` : null,
		deferred > 0 ? `${deferred} deferred` : null,
		blockingProblems(repository.problems).length > 0
			? `${blockingProblems(repository.problems).length} problem${blockingProblems(repository.problems).length === 1 ? '' : 's'}`
			: null,
	]
		.filter((value): value is string => value !== null)
		.join(' · ');
	const attention =
		repository.status === 'error' || repository.status === 'updates' || repository.status === 'review' || repository.checks === 'failure';
	const searchText = [
		repository.name,
		repository.reason ?? '',
		...repository.projects.map((project) => `${project.path} ${project.manager ?? ''} ${project.status}`),
		...repository.findings.map((finding) => `${finding.package} ${finding.project}`),
		...repository.problems.map(({project, message}) => `${project} ${message}`),
	]
		.join(' ')
		.toLowerCase();
	const local = repository.url === '';
	const meta = local
		? ['local working copy']
		: [
				escapeHtml(repository.defaultBranch),
				`pushed ${shortDate(repository.pushedAt)}`,
				...(repository.checks === 'none' ? [] : [`CI ${escapeHtml(repository.checks)}`]),
				...(repository.private ? ['private'] : []),
				...(repository.archived ? ['archived'] : []),
				...(repository.fork ? ['fork'] : []),
			];
	const body = [
		`<div class="repo-links">${local ? '' : `<a href="${escapeHtml(repository.url)}">${escapeHtml(repository.url)}</a>`}${workingCopySummary(repository)}</div>`,
		selectable > 0
			? `<div class="repo-actions"><label class="repository-select-label"><input type="checkbox" class="repository-select" aria-label="Select updates in ${escapeHtml(repository.name)}"> Select repository updates</label><button type="button" class="repo-copy" data-label="Copy AI prompt" data-copy-repository="${escapeHtml(repository.name)}" data-copy-kind="ai" disabled>Copy AI prompt</button><button type="button" class="repo-copy" data-label="Copy CLI commands" data-copy-repository="${escapeHtml(repository.name)}" data-copy-kind="cli" disabled>Copy CLI commands</button></div>`
			: '',
		projects.join('\n'),
		repositoryProblems(repository),
		repositoryWarnings(repository),
		local ? '' : repositoryMeta(repository),
	].join('\n');
	return `<section id="repo-${escapeHtml(repository.name)}" class="repository" data-attention="${attention}" data-search="${escapeHtml(searchText)}">
		<details${local ? ' open' : ''}>
			<summary>
				<span class="repo-heading"><strong>${escapeHtml(repository.name)}</strong><span class="status status-${escapeHtml(repository.status)}">${escapeHtml(statusLabels[repository.status])}</span></span>
				<span class="repo-counts">${escapeHtml(counts || statusLabels[repository.status])}</span>
				<span class="repo-meta muted">${meta.join(' · ')}</span>
			</summary>
			<div class="repo-body">${body}</div>
		</details>
	</section>`;
}

const styles = `:root { color-scheme: light dark; --bg: #f6f8fa; --surface: #ffffff; --ink: #1f2328; --muted: #57606a; --line: #d0d7de; --accent: #0969da; --accent-ink: #ffffff; --good: #1a7f37; --warn: #9a6700; --bad: #cf222e; --code: #eff1f3; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --surface: #161b22; --ink: #e6edf3; --muted: #8b949e; --line: #30363d; --accent: #388bfd; --accent-ink: #ffffff; --good: #3fb950; --warn: #d29922; --bad: #f85149; --code: #21262d; } }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px; background: var(--bg); color: var(--ink); font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; line-height: 1.45; }
main { max-width: 1280px; margin: 0 auto; }
h1 { margin: 0 0 4px; font-size: 1.6rem; }
h2 { margin: 0; font-size: 1.2rem; }
h4 { margin: 0; font-size: .95rem; }
.page-meta, .muted { color: var(--muted); font-size: .8rem; }
.overview { display: flex; flex-wrap: wrap; gap: 8px; margin: 16px 0; }
.metric { display: inline-flex; align-items: baseline; gap: 8px; padding: 7px 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); font-size: .82rem; }
.metric-label { color: var(--muted); }
.metric-count { font-size: 1.05rem; }
.selection-toolbar { position: sticky; top: 0; z-index: 10; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 8px 14px; margin: 0 0 14px; padding: 10px 12px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
.selection-toolbar label { display: inline-flex; align-items: center; gap: 6px; font-size: .86rem; }
.selection-all { font-weight: 650; }
#selection-count { color: var(--muted); font-size: .84rem; }
.selection-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
.selection-copy { padding: 7px 11px; border: 1px solid var(--accent); border-radius: 6px; background: var(--accent); color: var(--accent-ink); font: inherit; font-size: .84rem; font-weight: 650; cursor: pointer; }
.selection-copy:hover:not(:disabled) { filter: brightness(.92); }
.selection-copy:focus-visible, input:focus-visible, a:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.selection-copy:disabled { opacity: .5; cursor: not-allowed; }
.selection-option { padding: 7px 11px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--ink); font: inherit; font-size: .84rem; cursor: pointer; }
.selection-option:disabled { opacity: .5; cursor: not-allowed; }
.repo-copy { padding: 4px 8px; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); color: var(--ink); font: inherit; font-size: .78rem; cursor: pointer; }
.repo-copy:hover:not(:disabled) { filter: brightness(.95); }
.repo-copy:disabled { opacity: .5; cursor: not-allowed; }
.selection-hint { grid-column: 1 / -1; margin: 0; color: var(--muted); font-size: .8rem; }
.selection-hint:empty { display: none; }
.toolbar-filters { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding-top: 8px; border-top: 1px solid var(--line); }
.search-label { flex: 1 1 260px; }
.search-label input { width: 100%; padding: 6px 9px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--ink); font: inherit; font-size: .84rem; }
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
.status { display: inline-block; padding: 1px 8px; border: 1px solid var(--line); border-radius: 999px; font-size: .72rem; font-weight: 600; color: var(--muted); }
.status-updates, .status-review { color: var(--warn); }
.status-clean { color: var(--good); }
.status-error { color: var(--bad); }
.repo-body { padding: 12px 14px 14px; }
.repo-links { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; font-size: .84rem; }
a { color: var(--accent); }
code { padding: 1px 4px; border-radius: 4px; background: var(--code); font-size: .82em; overflow-wrap: anywhere; }
.repo-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0 2px; }
.repository-select-label { display: inline-flex; align-items: center; gap: 6px; margin: 10px 0 2px; font-size: .82rem; cursor: pointer; }
.repo-actions .repository-select-label { margin: 0; }
.project { margin-top: 12px; }
.project-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
.project-meta { margin-bottom: 6px; }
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
.action-blocked, .action-deferred, .action-acknowledged { color: var(--muted); }
.reason { margin: 4px 0 0; color: var(--muted); font-size: .78rem; }
.technical { margin-top: 6px; color: var(--muted); font-size: .78rem; }
.technical summary { cursor: pointer; }
.technical dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 10px; margin: 6px 0; }
.technical dt { color: var(--muted); }
.technical dd { margin: 0; overflow-wrap: anywhere; }
.problems { margin-top: 12px; color: var(--bad); }
.problems ul, .technical ul { margin: 6px 0; padding-left: 20px; }
input[type='checkbox'] { width: 15px; height: 15px; accent-color: var(--accent); cursor: pointer; }
[hidden] { display: none !important; }
.visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
@media (max-width: 760px) { body { padding: 12px; } .selection-toolbar { grid-template-columns: minmax(0, 1fr); } .selection-actions { justify-content: flex-start; } .selection-toolbar { position: static; } .repo-meta { margin-left: 0; text-align: left; } }`;

/** Renders the interactive dashboard for a single-checkout `check --html` report. */
export function renderLocalDashboard(report: Report, root: string): string {
	const findings = report.findings;
	const updates = findings.filter(({status}) => status === 'update').length;
	const review = findings.filter(({status}) => status === 'manual' || status === 'unsupported').length;
	const blocked = findings.filter(({status}) => status === 'blocked').length;
	const deferred = findings.filter(({status}) => status === 'deferred').length;
	const outdated = findings.filter(({status}) => status !== 'linked' && status !== 'unsupported' && status !== 'acknowledged').length;
	const blocking = blockingProblems(report.problems);
	const status = repositoryStatus(report.projects.length, findings, blocking.length);
	const unsupported = [...new Set(blocking.map(({project}) => project))]
		.filter((path) => !report.projects.some((project) => project.path === path || project.workspace === path))
		.map((path): FleetProject => ({
			path,
			manager: null,
			workspace: null,
			lockfile: null,
			verify: null,
			status: 'unsupported',
		}));
	const projects: readonly FleetProject[] = [
		...report.projects.map((project) => ({...project, status: 'supported' as const})),
		...unsupported,
	].sort((left, right) => left.path.localeCompare(right.path, 'en'));
	const repository: FleetRepository = {
		name: basename(root) || root,
		url: '',
		localPath: root,
		localKind: 'configured',
		localReady: true,
		private: false,
		archived: false,
		fork: false,
		defaultBranch: '',
		pushedAt: null,
		commit: null,
		latestRelease: null,
		checks: 'none',
		deployment: null,
		status,
		reason: null,
		totals: {
			projects: report.projects.length,
			outdated,
			eligible: updates,
			review,
			blocked,
			deferred,
			linked: findings.filter(({status: state}) => state === 'linked').length,
			unsupported: findings.filter(({status: state}) => state === 'unsupported').length,
			problems: blocking.length,
		},
		projects,
		findings,
		problems: report.problems,
		warnings: [],
	};
	const metrics = [
		countBadge('Projects', projects.length),
		countBadge('Compatible updates', updates),
		countBadge('Manual review', review),
		countBadge('Waiting for compatibility', blocked),
		countBadge('Deferred', deferred),
		countBadge('Scan problems', blocking.length),
	].join('');
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dependency maintenance report</title>
<style>${styles}</style>
</head>
<body>
<main>
<header>
	<h1>Dependency maintenance report</h1>
	<p class="page-meta"><code>${escapeHtml(root)}</code></p>
</header>
<section class="overview" aria-label="Overview">${metrics}</section>
<section class="selection-toolbar" aria-label="Update selection">
	<label class="selection-all"><input type="checkbox" id="select-all-updates" disabled> Select all</label>
	<p id="selection-count" role="status" aria-live="polite">0 selected</p>
	<div class="selection-actions">
		<button type="button" id="select-cli-compatible" class="selection-option" disabled>Select CLI-compatible updates</button>
		<button type="button" id="copy-ai-prompt" class="selection-copy" data-label="Copy AI prompt" disabled>Copy AI prompt</button>
		<button type="button" id="copy-cli-commands" class="selection-copy" data-label="Copy CLI commands" disabled>Copy CLI commands</button>
	</div>
	<p id="selection-hint" class="selection-hint" role="status" aria-live="polite">Select updates to generate an AI prompt or CLI commands.</p>
</section>
<section aria-label="Dependencies">
${repositoryCard(repository)}
</section>
</main>
${browserScript}
</body>
</html>`;
}

/** Renders the self-contained interactive browser dashboard for a fleet scan. */
export function renderFleetDashboard(report: FleetReport): string {
	const summary = dashboardTotals(report);
	const metrics = [
		countBadge('Repositories', report.repositories.length),
		countBadge('Compatible updates', summary.updates),
		countBadge('Manual review', summary.review),
		countBadge('Waiting for compatibility', summary.blocked),
		countBadge('Scan errors', summary.errors),
	].join('');
	const cards = report.repositories.map(repositoryCard).join('\n');
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dependency maintenance dashboard</title>
<style>${styles}</style>
</head>
<body>
<main>
<header>
	<h1>Dependency maintenance dashboard</h1>
	<p class="page-meta">${escapeHtml(report.owner)} · generated ${escapeHtml(timestamp(report.generatedAt))}</p>
</header>
<section class="overview" aria-label="Overview">${metrics}</section>
<section class="selection-toolbar" aria-label="Update selection">
	<label class="selection-all"><input type="checkbox" id="select-all-updates" disabled> Select all</label>
	<p id="selection-count" role="status" aria-live="polite">0 selected</p>
	<div class="selection-actions">
		<button type="button" id="select-cli-compatible" class="selection-option" disabled>Select CLI-compatible updates</button>
		<button type="button" id="copy-ai-prompt" class="selection-copy" data-label="Copy AI prompt" disabled>Copy AI prompt</button>
		<button type="button" id="copy-cli-commands" class="selection-copy" data-label="Copy CLI commands" disabled>Copy CLI commands</button>
	</div>
	<p id="selection-hint" class="selection-hint" role="status" aria-live="polite">Select updates to generate an AI prompt or CLI commands.</p>
	<div class="toolbar-filters">
		<label><input type="checkbox" id="only-problems" checked> Only repositories requiring attention</label>
		<label class="search-label">Search repositories or packages <input type="search" id="repo-search" placeholder="Filter by repository, project, or package"></label>
	</div>
</section>
<section aria-label="Repositories">
${cards || '<p class="muted">No repositories were found.</p>'}
</section>
</main>
${browserScript}
</body>
</html>`;
}
