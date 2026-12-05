#!/usr/bin/env node

import {readFile, realpath} from 'node:fs/promises';
import {resolve} from 'node:path';

import {z} from 'zod';

import {apply} from './apply.js';
import {errorMessage, parseCli, readConfig} from './config.js';
import {describe, plain, print, showInventory, showReport, writeReport} from './output.js';
import {discover, portablePath, type Inventory} from './project.js';
import {isUpdate, scan, type Report} from './scan.js';

const HELP = `Usage: dependency-maintainer <command> [options]

  discover                     List supported projects and workspace ownership
  check                        Report outdated dependencies found in lockfiles
  explain <id>                 Explain a finding from a fresh scan
  update <id> | --all          Preview eligible updates; --apply verifies and applies them

  --root <path>                Scan directory (default: current directory)
  --config <path>              Config file (default: dependency-maintainer.config.json under the root)
  --project <path>             Limit check, explain, or update to a project relative to the root
  --json                       Write machine-readable output to stdout
  --html <path>                Write an HTML report (check only)
  -h, --help                   Show this help
  -v, --version                Show the version

Exit codes: 0 complete, 1 command or verification failure, 2 incomplete scan.`;

async function updateCommand(
	root: string,
	inventory: Inventory,
	report: Report,
	id: string | undefined,
	options: ReturnType<typeof parseCli>['values'],
	signal: AbortSignal,
): Promise<number> {
	const selected = id === undefined ? report.findings : report.findings.filter((item) => item.id === id);
	if (id !== undefined && selected.length === 0) {
		const message = `No current finding with ID ${id}. Run check for current IDs.`;
		if (!report.problems.length) {
			throw new Error(message);
		}
		console.error(plain(message));
	}
	const updates = selected.filter(isUpdate);
	const excluded = selected.filter((item) => !isUpdate(item) && (id !== undefined || item.status !== 'unsupported'));
	const canApply = report.problems.length === 0;
	if (options.apply && !canApply) {
		console.error('Updates were not applied because the scan was incomplete.');
	}
	const changed = options.apply && canApply && updates.length > 0 ? await apply(root, inventory.projects, updates, signal) : [];
	const output = {version: 1, updates, excluded, changed, problems: report.problems};
	print(output, options.json ?? false, () =>
		[
			`${updates.length} eligible update(s), ${excluded.length} excluded.`,
			...updates.map((item) => `${item.id}: ${item.current} → ${item.target} (${item.reason})`),
			...excluded.map(describe),
			...report.problems.map(({project, message}) => `! ${project}: ${message}`),
			...changed.map((path) => `Updated ${path}`),
			...(changed.length > 0 ? ['Refresh installed dependencies with your package manager.'] : []),
		].join('\n'),
	);
	return canApply ? (options.apply && id !== undefined && !updates.length ? 1 : 0) : 2;
}

async function main(args: readonly string[], signal: AbortSignal): Promise<number> {
	const {
		values,
		positionals: [command, id, ...extra],
	} = parseCli(args);
	if (values.version) {
		const text = await readFile(new URL('../package.json', import.meta.url), 'utf8');
		console.log(z.object({version: z.string()}).parse(JSON.parse(text)).version);
		return 0;
	}
	if (values.help || command === undefined) {
		console.log(HELP);
		return 0;
	}
	if (
		extra.length > 0 ||
		(command !== 'discover' && command !== 'check' && command !== 'explain' && command !== 'update') ||
		(command !== 'update' && (values.apply || values.all)) ||
		(command !== 'check' && values.html !== undefined) ||
		(command === 'discover' && values.project !== undefined) ||
		((command === 'check' || command === 'discover') && id !== undefined) ||
		(command === 'explain' && id === undefined) ||
		(command === 'update' && (id === undefined) === !values.all)
	) {
		throw new Error(HELP);
	}
	if (process.platform !== 'darwin' && process.platform !== 'linux') {
		throw new Error('Supported platforms: macOS and Linux.');
	}
	const root = await realpath(resolve(values.root ?? '.'));
	const config = await readConfig(root, values.config);
	const inventory = await discover(root, config);
	signal.throwIfAborted();
	if (command === 'discover') {
		showInventory(inventory, values.json ?? false);
		return inventory.problems.length ? 2 : 0;
	}
	const project = values.project === undefined ? undefined : portablePath(root, resolve(root, values.project));
	const report = await scan(inventory, project, config, signal);
	if (command === 'update') {
		return updateCommand(root, inventory, report, id, values, signal);
	}
	if (command === 'explain') {
		const finding = report.findings.find((item) => item.id === id);
		if (!finding && !report.problems.length) {
			throw new Error(`No current finding with ID ${id}. Run check for current IDs.`);
		}
		showReport({...report, findings: finding ? [finding] : []}, values.json ?? false);
		return report.problems.length ? 2 : 0;
	}
	if (values.html !== undefined) {
		console.error(plain(`HTML report: ${await writeReport(values.html, report)}`));
	}
	showReport(report, values.json ?? false);
	return report.problems.length ? 2 : 0;
}

const controller = new AbortController();
let interruptCode: number | undefined;
const interrupt = (): void => {
	interruptCode = 130;
	controller.abort();
};
const terminate = (): void => {
	interruptCode = 143;
	controller.abort();
};
process.on('SIGINT', interrupt);
process.on('SIGTERM', terminate);
try {
	const code = await main(process.argv.slice(2), controller.signal);
	process.exitCode = interruptCode ?? code;
} catch (error) {
	console.error(plain(errorMessage(error)));
	process.exitCode = interruptCode ?? 1;
} finally {
	process.off('SIGINT', interrupt);
	process.off('SIGTERM', terminate);
}
