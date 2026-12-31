import {mkdir, mkdtemp, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {stripVTControlCharacters} from 'node:util';

import {renderReport} from './html.js';
import {blockingProblems, type Inventory, type Problem} from './project.js';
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
	const outdated = report.findings.filter(
		({status}) => status !== 'linked' && status !== 'unsupported' && status !== 'acknowledged',
	).length;
	const eligible = report.findings.filter(({status}) => status === 'update').length;
	return `${report.projects.length} project(s), ${outdated} outdated, ${eligible} eligible, ${blockingProblems(report.problems).length} problem(s).`;
}

export function showReport(report: Report, json: boolean): void {
	print(report, json, () => [totals(report), ...report.findings.map(describe), ...problemText(report.problems)].join('\n'));
}

export function writeReport(path: string, report: Report, root: string): Promise<string> {
	return writeHtml(path, renderReport(report, root));
}

export function writeHtml(path: string, content: string): Promise<string> {
	return writeAtomic(path, content);
}

async function writeAtomic(path: string, content: string): Promise<string> {
	const destination = resolve(path);
	await mkdir(dirname(destination), {recursive: true});
	const temporary = await mkdtemp(join(dirname(destination), '.dependency-report-'));
	const file = join(temporary, 'report.html');
	try {
		await writeFile(file, content, {mode: 0o600});
		await rename(file, destination);
	} finally {
		await rm(temporary, {recursive: true, force: true});
	}
	return destination;
}
