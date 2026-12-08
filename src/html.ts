import {type FleetReport, type FleetRepository, type FleetStatus} from './fleet.js';
import {type Problem, type Section} from './project.js';
import {type Finding, type Report} from './scan.js';

function escapeHtml(text: string): string {
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function problemText(problems: readonly Problem[]): string[] {
	return problems.map(({project, message}) => `! ${project}: ${message}`);
}

function totals(report: Report): string {
	const outdated = report.findings.filter(({status}) => status !== 'unsupported').length;
	const eligible = report.findings.filter(({status}) => status === 'update').length;
	return `${report.projects.length} project(s), ${outdated} outdated, ${eligible} eligible, ${report.problems.length} problem(s).`;
}

/** Renders the single-checkout report written by `check --html`. */
export function renderReport(report: Report): string {
	const rows = report.findings.map((item) => {
		const cells = [
			item.project,
			item.package,
			item.section,
			item.declared,
			item.current,
			item.latest,
			item.target,
			item.status,
			item.reason,
			item.id,
		];
		return `<tr>${cells.map((cell) => `<td>${escapeHtml(cell ?? '—')}</td>`).join('')}</tr>`;
	});
	const problems = problemText(report.problems).map((text) => `<li>${escapeHtml(text)}</li>`);
	const projects = report.projects.map(({path, manager, workspace}) => `<li>${escapeHtml(`${path} (${manager}; root ${workspace})`)}</li>`);
	return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dependency Maintainer Report</title>
<style>
:root{color-scheme:light dark}body{font-family:system-ui,sans-serif;margin:2rem}
table{border-collapse:collapse}th,td{text-align:left;padding:.45rem;vertical-align:top;border-bottom:1px solid GrayText}
.findings{overflow-x:auto}td{overflow-wrap:anywhere}
</style>
<main><h1>Dependency Maintainer Report</h1><p>${escapeHtml(totals(report))}</p>
<h2>Findings</h2><div class="findings"><table><thead><tr>
<th>Project</th><th>Package</th><th>Section</th><th>Declared</th><th>Locked</th><th>Latest</th><th>Candidate</th><th>Status</th><th>Reason</th><th>ID</th>
</tr></thead><tbody>${rows.join('\n')}</tbody></table></div>
<h2>Projects</h2><ul>${projects.join('\n')}</ul>
<h2>Scan problems</h2>${problems.length ? `<ul>${problems.join('\n')}</ul>` : '<p>None.</p>'}
</main></html>`;
}

const statusLabels: Record<FleetStatus, string> = {
	updates: 'Updates available',
	review: 'Needs review',
	deferred: 'Postponed',
	clean: 'Up to date',
	unsupported: 'No npm/pnpm project',
	skipped: 'Skipped',
	error: 'Needs attention',
};

const statusColors: Record<FleetStatus, string> = {
	updates: '#9a6700',
	review: '#9a6700',
	deferred: '#57606a',
	clean: '#1a7f37',
	unsupported: '#57606a',
	skipped: '#57606a',
	error: '#cf222e',
};

const card = 'border:1px solid #d0d7de;border-radius:6px;padding:14px 16px;margin:16px 0';
const linkStyle = 'color:#0969da';
const separator = 'border-bottom:1px solid #d0d7de';
const metaLine = 'margin-top:2px;color:#57606a;font-size:12px';
const attentionRank: Record<FleetStatus, number> = {error: 0, updates: 1, review: 2, deferred: 3, clean: 4, unsupported: 5, skipped: 6};

const sectionLabels: Record<Section, string> = {
	dependencies: 'Prod',
	devDependencies: 'Dev',
	optionalDependencies: 'Optional',
	peerDependencies: 'Peer',
};

function repositoryAnchor(repository: FleetRepository): string {
	return `repo-${repository.name}`;
}

function repositoryLink(repository: FleetRepository): string {
	return `<a href="#${escapeHtml(repositoryAnchor(repository))}" style="${linkStyle}">${escapeHtml(repository.name)}</a>`;
}

function statusText(status: FleetStatus): string {
	return `<span style="color:${statusColors[status]};font-weight:600">${statusLabels[status]}</span>`;
}

function badge(label: string): string {
	return `<span style="display:inline-block;margin-left:6px;padding:0 6px;border:1px solid #d0d7de;border-radius:9px;color:#57606a;font-size:11px;font-weight:400;vertical-align:middle">${escapeHtml(label)}</span>`;
}

function timestamp(value: string): string {
	return `${value.replace('T', ' ').slice(0, 16)} UTC`;
}

function shortDate(value: string | null): string {
	return value === null ? '—' : value.slice(0, 10);
}

function summaryCounts(report: FleetReport): readonly {label: string; value: number}[] {
	const count = (status: FleetStatus): number => report.repositories.filter((repository) => repository.status === status).length;
	return [
		{label: 'Repositories', value: report.repositories.length},
		{label: 'Need attention', value: count('error')},
		{label: 'Updates available', value: count('updates')},
		{label: 'Need review', value: count('review')},
		{label: 'Postponed', value: count('deferred')},
		{label: 'Up to date', value: count('clean')},
		{label: 'No npm/pnpm project', value: count('unsupported')},
		{label: 'Skipped', value: count('skipped')},
	];
}

function attention(report: FleetReport): readonly FleetRepository[] {
	return report.repositories
		.filter(
			(repository) =>
				repository.status === 'error' ||
				repository.status === 'updates' ||
				repository.status === 'review' ||
				repository.checks === 'failure',
		)
		.sort((left, right) => attentionRank[left.status] - attentionRank[right.status]);
}

function attentionNotes(repository: FleetRepository): readonly string[] {
	const parts: string[] = [];
	if (repository.status === 'error') {
		parts.push(repository.reason ?? 'Scan incomplete.');
	}
	if (repository.status === 'updates') {
		parts.push(`${repository.totals.outdated} outdated · ${repository.totals.eligible} eligible`);
	}
	if (repository.status === 'review') {
		parts.push(`${repository.totals.review} need review`);
	}
	if (repository.checks === 'failure') {
		parts.push('CI failing');
	}
	return parts;
}

function attentionDetail(repository: FleetRepository): string {
	const parts = attentionNotes(repository);
	return parts.length > 0 ? parts.map((part) => escapeHtml(part)).join(' · ') : escapeHtml(statusLabels[repository.status]);
}

function repositoryRow(repository: FleetRepository): string {
	const release =
		repository.latestRelease === null
			? null
			: `release <a href="${escapeHtml(repository.latestRelease.url)}" style="${linkStyle}">${escapeHtml(repository.latestRelease.tag)}</a>`;
	const deployment =
		repository.deployment === null
			? null
			: `${escapeHtml(repository.deployment.environment)}: ${escapeHtml(repository.deployment.state)} (${shortDate(repository.deployment.createdAt)})`;
	const facts = [
		escapeHtml(repository.defaultBranch),
		`pushed ${shortDate(repository.pushedAt)}`,
		...(release === null ? [] : [release]),
		`CI ${escapeHtml(repository.checks)}`,
		...(deployment === null ? [] : [deployment]),
	];
	const badges = [
		...(repository.private ? ['private'] : []),
		...(repository.fork ? ['fork'] : []),
		...(repository.archived ? ['archived'] : []),
	]
		.map(badge)
		.join('');
	const note =
		repository.totals.projects > 0
			? `${repository.totals.outdated} outdated · ${repository.totals.eligible} eligible`
			: repository.status === 'error' || repository.status === 'skipped'
				? repository.reason === null
					? null
					: escapeHtml(repository.reason)
				: null;
	const lines = [
		`<div style="font-size:14px;font-weight:600">${repositoryLink(repository)}${badges}</div>`,
		`<div style="${metaLine}">${facts.join(' · ')}</div>`,
		...(note === null ? [] : [`<div style="${metaLine}">${note}</div>`]),
	];
	return `<tr><td style="padding:9px 10px;${separator};vertical-align:top;font-size:13px;word-break:break-word">${lines.join('')}</td><td style="width:150px;padding:9px 10px;${separator};vertical-align:top;font-size:13px;white-space:nowrap;text-align:right">${statusText(repository.status)}</td></tr>`;
}

function findingRow(finding: Finding): string {
	const versions = [
		`declared ${finding.declared}`,
		`locked ${finding.current ?? '—'}`,
		`latest ${finding.latest ?? '—'}`,
		...(finding.target === undefined ? [] : [`candidate ${finding.target}`]),
	].join(' · ');
	const lines = [
		`<div style="font-size:13px;font-weight:600">${escapeHtml(finding.package)}</div>`,
		`<div style="${metaLine}"><span>${escapeHtml(sectionLabels[finding.section])}</span> · ${escapeHtml(versions)}</div>`,
		`<div style="${metaLine}">${escapeHtml(finding.reason)}</div>`,
	];
	return `<tr><td style="padding:8px 10px;${separator};vertical-align:top;font-size:13px;word-break:break-word">${lines.join('')}</td><td style="width:110px;padding:8px 10px;${separator};vertical-align:top;font-size:13px;white-space:nowrap;text-align:right">${escapeHtml(finding.status)}</td></tr>`;
}

function findingsList(findings: readonly Finding[]): string {
	return `<table role="presentation" style="border-collapse:collapse;width:100%;table-layout:fixed;border-top:1px solid #d0d7de;margin:6px 0"><tbody>${findings
		.map(findingRow)
		.join('\n')}</tbody></table>`;
}

function repositoryDetails(repository: FleetRepository): string {
	const parts: string[] = [];
	if (repository.findings.length > 0) {
		parts.push(`<h3 style="margin:18px 0 4px;font-size:15px">Findings</h3>${findingsList(repository.findings)}`);
	}
	if (repository.problems.length > 0) {
		parts.push(
			`<h3 style="margin:18px 0 4px;font-size:15px">Problems</h3><ul style="margin:4px 0;padding-left:20px">${repository.problems
				.map(({project, message}) => `<li style="font-size:13px">${escapeHtml(`${project}: ${message}`)}</li>`)
				.join('')}</ul>`,
		);
	}
	if (repository.warnings.length > 0) {
		parts.push(
			`<h3 style="margin:18px 0 4px;font-size:15px">Metadata warnings</h3><ul style="margin:4px 0;padding-left:20px">${repository.warnings
				.map((warning) => `<li style="font-size:13px">${escapeHtml(warning)}</li>`)
				.join('')}</ul>`,
		);
	}
	const reason = repository.reason === null || repository.status === 'unsupported' ? '' : ` · ${escapeHtml(repository.reason)}`;
	const status = `${statusText(repository.status)}${reason}`;
	return `<section id="${escapeHtml(repositoryAnchor(repository))}" style="${card}"><h2 style="margin:0 0 4px;font-size:17px">${escapeHtml(repository.name)}</h2>
<p style="margin:0 0 4px;font-size:13px">${status} · <a href="${escapeHtml(repository.url)}" style="${linkStyle}">View on GitHub</a></p>
${parts.join('')}</section>`;
}

/**
 * Renders the fleet digest as a self-contained HTML document.
 *
 * Uses inline styles only so mail clients keep the layout, and references no
 * remote images or scripts.
 */
export function renderFleetReport(report: FleetReport): string {
	const summary = summaryCounts(report)
		.map(
			({label, value}) =>
				`<span style="display:inline-block;margin:0 6px 6px 0;padding:3px 10px;border:1px solid #d0d7de;border-radius:12px;font-size:12px;white-space:nowrap"><span style="color:#57606a">${escapeHtml(label)}</span> <strong>${value}</strong></span>`,
		)
		.join('');
	const attentionItems = attention(report)
		.map((repository) => `<li style="font-size:13px;margin:2px 0">${repositoryLink(repository)} — ${attentionDetail(repository)}</li>`)
		.join('');
	const rows = report.repositories.map(repositoryRow).join('\n');
	const details = report.repositories.map(repositoryDetails).join('\n');
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dependency maintenance digest</title></head>
<body style="margin:0;padding:24px;background:#f6f8fa;color:#1f2328;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
<main style="max-width:960px;margin:0 auto;background:#ffffff;border:1px solid #d0d7de;border-radius:8px;padding:24px">
<h1 style="margin:0 0 4px;font-size:24px">Dependency maintenance digest</h1>
<p style="margin:0 0 14px;color:#57606a;font-size:13px">${escapeHtml(report.owner)} · generated ${escapeHtml(timestamp(report.generatedAt))}</p>
<div style="margin:0 0 6px">${summary}</div>
<h2 style="margin:24px 0 6px;font-size:18px">Needs attention</h2>
${attentionItems.length > 0 ? `<ul style="margin:0;padding-left:20px">${attentionItems}</ul>` : '<p style="margin:0;color:#1a7f37;font-size:13px">Nothing needs attention.</p>'}
<h2 style="margin:24px 0 6px;font-size:18px">Repositories</h2>
<table role="presentation" style="border-collapse:collapse;width:100%;table-layout:fixed;border-top:1px solid #d0d7de"><tbody>${rows}</tbody></table>
${details}
</main></body></html>`;
}

/** Renders the plain-text alternative carried in the same email. */
export function renderFleetText(report: FleetReport): string {
	const lines = [`Dependency maintenance digest — ${report.owner} — ${timestamp(report.generatedAt)}`, ''];
	lines.push(
		summaryCounts(report)
			.map(({label, value}) => `${label}: ${value}`)
			.join(' · '),
		'',
	);
	const items = attention(report);
	lines.push('Needs attention:');
	lines.push(
		...(items.length > 0
			? items.map((repository) => `- ${repository.name}: ${attentionNotes(repository).join(' · ') || statusLabels[repository.status]}`)
			: ['- Nothing needs attention.']),
		'',
		'Repositories:',
	);
	for (const repository of report.repositories) {
		lines.push(
			`- ${repository.name} [${repository.status}] ${repository.totals.outdated} outdated, ${repository.totals.eligible} eligible, ${repository.totals.problems} problem(s)`,
		);
		for (const finding of repository.findings) {
			lines.push(`    ${finding.status} ${finding.package}: ${finding.current ?? '?'} → ${finding.latest ?? '?'} (${finding.reason})`);
		}
		for (const problem of problemText(repository.problems)) {
			lines.push(`    ${problem}`);
		}
	}
	return lines.join('\n');
}
