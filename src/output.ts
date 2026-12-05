import {mkdir, mkdtemp, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {stripVTControlCharacters} from 'node:util';

import {type Inventory, type Problem} from './project.js';
import {type Finding, type Report} from './scan.js';

export function plain(text: string): string {
	return stripVTControlCharacters(text);
}

export function print(value: unknown, asJson: boolean, text: () => string): void {
	console.log(asJson ? JSON.stringify(value, null, 2) : plain(text()));
}

function problemText(problems: readonly Problem[]): string[] {
	return problems.map(({project, message}) => `! ${project}: ${message}`);
}

export function describe(finding: Finding): string {
	const transition = finding.current && finding.latest ? `: ${finding.current} → ${finding.latest}` : '';
	const target = finding.target ? ` [candidate: ${finding.target}]` : '';
	return `${finding.status}  ${finding.id}${transition}${target}\n  Declared: ${finding.declared}. ${finding.reason}`;
}

export function showInventory(inventory: Inventory, json: boolean): void {
	const projects = inventory.projects.map(({path, scope}) => ({
		path,
		manager: scope.manager,
		workspace: scope.path,
		lockfile: scope.lockfile,
		verificationConfigured: scope.verify !== undefined,
	}));
	print({version: 1, projects, problems: inventory.problems}, json, () =>
		[
			`${projects.length} supported project(s).`,
			...projects.map(
				({path, manager, workspace, lockfile, verificationConfigured}) =>
					`${path}  ${manager} · root ${workspace} · ${lockfile ?? 'no lockfile'} · ${verificationConfigured ? 'verification configured' : 'no verification'}`,
			),
			...problemText(inventory.problems),
		].join('\n'),
	);
}

function totals(report: Report): string {
	const outdated = report.findings.filter(({status}) => status !== 'unsupported').length;
	const eligible = report.findings.filter(({status}) => status === 'update').length;
	return `${report.projects.length} project(s), ${outdated} outdated, ${eligible} eligible, ${report.problems.length} problem(s).`;
}

export function showReport(report: Report, json: boolean): void {
	print(report, json, () => [totals(report), ...report.findings.map(describe), ...problemText(report.problems)].join('\n'));
}

function escapeHtml(text: string): string {
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function html(report: Report): string {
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

export async function writeReport(path: string, report: Report): Promise<string> {
	const destination = resolve(path);
	await mkdir(dirname(destination), {recursive: true});
	const temporary = await mkdtemp(join(dirname(destination), '.dependency-report-'));
	const file = join(temporary, 'report.html');
	try {
		await writeFile(file, html(report), {mode: 0o600});
		await rename(file, destination);
	} finally {
		await rm(temporary, {recursive: true, force: true});
	}
	return destination;
}
