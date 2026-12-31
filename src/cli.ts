#!/usr/bin/env node

import {readFile, realpath} from 'node:fs/promises';
import {resolve} from 'node:path';

import {z} from 'zod';

import {apply} from './apply.js';
import {errorMessage, parseCli, parseDefer, readConfig, type Config, type DeferRule} from './config.js';
import {environment, githubToken, isInteractive, type Environment} from './environment.js';
import {fleetProblems, runFleet, type FleetReport} from './fleet.js';
import {fleetConfigPath, readFleetConfig, type FleetConfig} from './fleetConfig.js';
import {FleetProgress} from './fleetProgress.js';
import {renderFleetSummary} from './fleetSummary.js';
import {renderFleetDashboard} from './dashboard.js';
import {listRepositories} from './github.js';
import {renderFleetReport, renderFleetText} from './html.js';
import {sendMail} from './mail.js';
import {describe, plain, print, showInventory, showReport, writeHtml, writeReport} from './output.js';
import {blockingProblems, discover, portablePath, type Inventory} from './project.js';
import {isUpdate, scan, type Report} from './scan.js';
import {announceReport, openBrowserUrl} from './terminal.js';
import {startDashboardServer} from './webServer.js';

const HELP = `Usage: dependency-maintainer <command> [options]

  discover                     List supported projects and workspace ownership
  check                        Report outdated dependencies found in lockfiles
  explain <id>                 Explain a finding from a fresh scan
  update <id>... | --all       Preview eligible updates; --apply updates, verifies, commits, and pushes them
  fleet inventory              Inventory repositories owned by the signed-in or selected GitHub account
  fleet check                  Clone, scan, and report every selected repository
  fleet serve                  Start the interactive local web dashboard and scan repositories

  --root <path>                Scan directory (default: current directory)
  --config <path>              Config file (default: dependency-maintainer.config.json or dependency-maintainer.fleet.json)
  --owner <login>              Fleet account (overrides config; defaults to the signed-in user)
  --port <port>                Port for fleet serve (default: an available port)
  --project <path>             Limit check, explain, or update to a project relative to the root
  --json                       Write machine-readable output to stdout
  --html <path>                Write an HTML report (check or fleet check)
  --no-html                    Skip the default ./report.html (fleet check only)
  --open                       Open the saved report or dashboard in an interactive terminal
  --mail                       Email the fleet digest (fleet check only)
  --default-minimum-release-age <minutes>
                               Fallback when pnpm reports no minimum release age
  --defer <package[@range]>    Postpone matching updates (repeatable, e.g. typescript@7)
  -h, --help                   Show this help
  -v, --version                Show the version

Fleet check writes ./report.html by default unless --json, --mail, or --no-html is set.
Fleet authentication: GITHUB_TOKEN, then GitHub CLI (gh auth login) for github.com.
Exit codes: 0 complete, 1 command or verification failure, 2 incomplete scan.`;

async function updateCommand(
	root: string,
	inventory: Inventory,
	report: Report,
	ids: readonly string[],
	options: ReturnType<typeof parseCli>['values'],
	signal: AbortSignal,
): Promise<number> {
	const requested = new Set(ids);
	const selected = ids.length === 0 ? report.findings : report.findings.filter((item) => requested.has(item.id));
	const missing = ids.filter((id) => !report.findings.some((item) => item.id === id));
	if (missing.length > 0) {
		const message =
			missing.length === 1
				? `No current finding with ID ${missing[0]}. Run check for current IDs.`
				: `No current findings with IDs ${missing.join(', ')}. Run check for current IDs.`;
		if (blockingProblems(report.problems).length === 0) {
			throw new Error(message);
		}
		console.error(plain(message));
	}
	const specific = ids.length > 0;
	const updates = selected.filter(isUpdate);
	const excluded = selected.filter(
		(item) => !isUpdate(item) && (specific || (item.status !== 'unsupported' && item.status !== 'acknowledged')),
	);
	const canApply = blockingProblems(report.problems).length === 0;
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
			...(changed.length > 0 ? ['Committed and pushed verified changes.'] : []),
		].join('\n'),
	);
	return canApply ? (options.apply && specific && !updates.length ? 1 : 0) : 2;
}

async function mailReport(config: FleetConfig, source: Environment, report: FleetReport, html: string): Promise<void> {
	if (config.mail === undefined) {
		throw new Error('Fleet mail is not configured. Add a "mail" section to the fleet configuration.');
	}
	if (source.SMTP_HOST === undefined) {
		throw new Error('SMTP_HOST is required to email the digest.');
	}
	if (source.SMTP_USER !== undefined && source.SMTP_PASS === undefined) {
		throw new Error('SMTP_PASS is required when SMTP_USER is set.');
	}
	const from = config.mail.from ?? source.SMTP_FROM;
	if (from === undefined) {
		throw new Error('Set mail.from or SMTP_FROM to the sender address.');
	}
	await sendMail(
		{
			host: source.SMTP_HOST,
			port: source.SMTP_PORT,
			secure: source.SMTP_SECURE,
			user: source.SMTP_USER,
			pass: source.SMTP_PASS,
			from,
			to: config.mail.to,
			subject: config.mail.subject ?? `Dependency maintenance digest - ${report.generatedAt.slice(0, 10)}`,
		},
		{html, text: renderFleetText(report)},
	);
	console.error(plain(`Digest mailed to ${config.mail.to.join(', ')}.`));
}

function portOverride(value: string | undefined): number | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (!/^\d+$/.test(value) || Number(value) > 65_535 || !Number.isSafeInteger(Number(value))) {
		throw new Error(`Invalid --port: ${value}. Expected an integer from 0 to 65535.`);
	}
	return Number(value);
}

function releaseAgeOverride(value: string | undefined): number | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
		throw new Error(`Invalid --default-minimum-release-age: ${value}. Expected a non-negative integer.`);
	}
	return Number(value);
}

function defaultReleaseAge(values: ReturnType<typeof parseCli>['values']): {readonly defaultMinimumReleaseAge?: number} {
	const value = releaseAgeOverride(values['default-minimum-release-age']);
	return value === undefined ? {} : {defaultMinimumReleaseAge: value};
}

function deferRules(values: ReturnType<typeof parseCli>['values']): readonly DeferRule[] {
	return (values.defer ?? []).map(parseDefer);
}

function withDefer(config: Config, rules: readonly DeferRule[]): Config {
	return rules.length === 0 ? config : {...config, defer: [...config.defer, ...rules]};
}

async function fleetCommand(
	subcommand: string | undefined,
	values: ReturnType<typeof parseCli>['values'],
	htmlPath: string | undefined,
	root: string,
	signal: AbortSignal,
): Promise<number> {
	const settings = await readFleetConfig(root, values.config);
	const config = {...settings, owner: values.owner?.trim() ?? settings.owner};
	if (config.owner === '') {
		throw new Error('--owner requires a GitHub user or organization login.');
	}
	const defer = deferRules(values);
	const effective = defer.length === 0 ? config : {...config, scan: {...config.scan, defer: [...config.scan.defer, ...defer]}};
	const source = environment();
	const startedAt = performance.now();
	const token = await githubToken(source, signal);
	if (subcommand === 'inventory') {
		const {owner, repositories} = await listRepositories({
			owner: config.owner,
			apiUrl: source.GITHUB_API_URL,
			token,
			signal,
		});
		print(
			{version: 1, owner, repositories},
			values.json ?? false,
			() =>
				`${repositories.length} repository(ies) for ${owner}.\n${repositories
					.map(
						(repository) =>
							`${repository.name}  ${repository.private ? 'private' : 'public'}${repository.archived ? ' · archived' : ''}${repository.fork ? ' · fork' : ''} · ${repository.defaultBranch} · pushed ${repository.pushedAt?.slice(0, 10) ?? 'never'}`,
					)
					.join('\n')}`,
		);
		return 0;
	}
	const progress = isInteractive() ? new FleetProgress(startedAt) : undefined;
	let report: FleetReport;
	try {
		report = await runFleet({
			root,
			config: effective,
			apiUrl: source.GITHUB_API_URL,
			token,
			signal,
			...(progress && {onProgress: progress.update}),
			...defaultReleaseAge(values),
		});
	} finally {
		progress?.stop();
	}
	const html = renderFleetReport(report);
	const saved = htmlPath === undefined ? undefined : await writeHtml(htmlPath, renderFleetDashboard(report));
	print(report, values.json ?? false, () =>
		renderFleetSummary(report, {elapsedMilliseconds: performance.now() - startedAt, detailed: values['no-html'] ?? false}),
	);
	if (saved !== undefined) {
		await announceReport(saved, values.open ?? false, signal);
	}
	if (values.mail ?? false) {
		await mailReport(config, source, report, html);
	}
	return fleetProblems(report) > 0 ? 2 : 0;
}

async function serveCommand(values: ReturnType<typeof parseCli>['values'], root: string, signal: AbortSignal): Promise<number> {
	const port = portOverride(values.port);
	const config = await readFleetConfig(root, values.config);
	const suppliedOwner = values.owner?.trim();
	if (suppliedOwner === '') {
		throw new Error('--owner requires a GitHub user or organization login.');
	}
	const source = environment();
	const token = await githubToken(source, signal);
	const server = await startDashboardServer({
		root,
		config,
		configPath: fleetConfigPath(root, values.config),
		...(suppliedOwner === undefined ? {} : {owner: suppliedOwner}),
		token,
		apiUrl: source.GITHUB_API_URL,
		...(port === undefined ? {} : {port}),
		...defaultReleaseAge(values),
		extraDefer: deferRules(values),
		signal,
	});
	console.log(plain(`Interactive dashboard: ${server.url}`));
	try {
		await openBrowserUrl(server.url, values.open ?? false, signal);
		await new Promise<void>((done) => {
			if (signal.aborted) {
				done();
			} else {
				signal.addEventListener('abort', () => done(), {once: true});
			}
		});
		return 0;
	} finally {
		await server.close();
	}
}

async function main(args: readonly string[], signal: AbortSignal): Promise<number> {
	const {values, positionals} = parseCli(args);
	const [command, ...commandArguments] = positionals;
	if (values.version) {
		const text = await readFile(new URL('../package.json', import.meta.url), 'utf8');
		console.log(z.object({version: z.string()}).parse(JSON.parse(text)).version);
		return 0;
	}
	if (values.help || command === undefined) {
		console.log(HELP);
		return 0;
	}
	const fleetSubcommand = command === 'fleet' ? commandArguments[0] : undefined;
	const fleetExtra = command === 'fleet' ? commandArguments.slice(1) : [];
	const isServe = command === 'fleet' && fleetSubcommand === 'serve';
	const ids = command === 'update' ? commandArguments : [];
	if (values['no-html'] && (command !== 'fleet' || fleetSubcommand !== 'check' || fleetExtra.length > 0 || values.html !== undefined)) {
		throw new Error('Use --no-html only with fleet check and without --html.');
	}
	const fleetInvalid =
		fleetExtra.length > 0 ||
		(fleetSubcommand !== 'inventory' && fleetSubcommand !== 'check' && fleetSubcommand !== 'serve') ||
		(values.apply ?? false) ||
		(values.all ?? false) ||
		values.project !== undefined ||
		(values.port !== undefined && !isServe) ||
		(isServe && (values.json || values.html !== undefined || (values['no-html'] ?? false) || (values.mail ?? false))) ||
		(fleetSubcommand === 'inventory' &&
			(values.html !== undefined ||
				(values.mail ?? false) ||
				values['default-minimum-release-age'] !== undefined ||
				(values.defer ?? []).length > 0));
	const unexpectedArguments =
		command === 'fleet' ? fleetExtra.length > 0 : command === 'update' ? false : commandArguments.length > (command === 'explain' ? 1 : 0);
	if (
		(command === 'fleet' && fleetInvalid) ||
		unexpectedArguments ||
		(command !== 'discover' && command !== 'check' && command !== 'explain' && command !== 'update' && command !== 'fleet') ||
		(command !== 'update' && (values.apply ?? false)) ||
		(command !== 'update' && (values.all ?? false)) ||
		(command !== 'check' && command !== 'fleet' && values.html !== undefined) ||
		(command !== 'fleet' && (values.mail ?? false)) ||
		(command !== 'fleet' && values.owner !== undefined) ||
		(command !== 'fleet' && values.port !== undefined) ||
		(command === 'discover' && (values.project !== undefined || values['default-minimum-release-age'] !== undefined)) ||
		(command === 'discover' && (values.defer ?? []).length > 0) ||
		(command === 'explain' && commandArguments.length !== 1) ||
		(command === 'update' && (ids.length === 0) === !values.all)
	) {
		throw new Error(HELP);
	}
	if (process.platform !== 'darwin' && process.platform !== 'linux') {
		throw new Error('Supported platforms: macOS and Linux.');
	}
	const defaultHtml = command === 'fleet' && fleetSubcommand === 'check' && !values.json && !values.mail && !values['no-html'];
	const htmlPath = values.html ?? (defaultHtml ? 'report.html' : undefined);
	if (values.open && htmlPath === undefined && !isServe) {
		throw new Error('--open requires a local HTML report. Use fleet check or specify --html <path> with check or fleet check.');
	}
	const root = await realpath(resolve(values.root ?? '.'));
	if (command === 'fleet' && fleetSubcommand === 'serve') {
		return serveCommand(values, root, signal);
	}
	if (command === 'fleet') {
		return fleetCommand(fleetSubcommand, values, htmlPath, root, signal);
	}
	const config = withDefer(await readConfig(root, values.config), deferRules(values));
	const inventory = await discover(root, config);
	signal.throwIfAborted();
	if (command === 'discover') {
		showInventory(inventory, values.json ?? false);
		return blockingProblems(inventory.problems).length > 0 ? 2 : 0;
	}
	const project = values.project === undefined ? undefined : portablePath(root, resolve(root, values.project));
	const report = await scan(inventory, project, config, signal, defaultReleaseAge(values));
	if (command === 'update') {
		return updateCommand(root, inventory, report, ids, values, signal);
	}
	if (command === 'explain') {
		const id = commandArguments[0];
		const finding = report.findings.find((item) => item.id === id);
		if (!finding && blockingProblems(report.problems).length === 0) {
			throw new Error(`No current finding with ID ${id}. Run check for current IDs.`);
		}
		showReport({...report, findings: finding ? [finding] : []}, values.json ?? false);
		return blockingProblems(report.problems).length > 0 ? 2 : 0;
	}
	const saved = htmlPath === undefined ? undefined : await writeReport(htmlPath, report, root);
	showReport(report, values.json ?? false);
	if (saved !== undefined) {
		await announceReport(saved, values.open ?? false, signal);
	}
	return blockingProblems(report.problems).length > 0 ? 2 : 0;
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
