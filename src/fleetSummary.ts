import {type FleetReport, type FleetRepository, type FleetStatus} from './fleet.js';
import {terminalLabel} from './terminal.js';

export type FleetSummaryOptions = {
	readonly elapsedMilliseconds: number;
	readonly detailed: boolean;
};

const STATUS_LABELS = {
	updates: 'Updates available',
	review: 'Need review',
	blocked: 'Blocked',
	deferred: 'Postponed',
	clean: 'Up to date',
	unsupported: 'Unsupported',
	error: 'Scan errors',
	skipped: 'Skipped',
} satisfies Record<FleetStatus, string>;

const STATUS_ORDER: readonly FleetStatus[] = ['updates', 'review', 'blocked', 'deferred', 'clean', 'unsupported', 'error', 'skipped'];
const MAX_CAUSE_LENGTH = 120;
const KNOWN_PACKAGE_CAUSES =
	/^(?:@[^/\s]+\/)?[^@\s/:]+: (?=(?:No matching locked version|Locked version does not satisfy|Registry latest tag|Cannot determine the pnpm version|Invalid pnpm referenceTime|pnpm view exited|npm view exited)\b)/;

/** Formats a scan duration for terminal summaries. */
export function formatElapsed(milliseconds: number): string {
	const seconds = Math.max(0, Math.floor(milliseconds / 1000));
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function plural(count: number, singular: string, pluralForm: string): string {
	return `${count} ${count === 1 ? singular : pluralForm}`;
}

function singleLine(text: string): string {
	return terminalLabel(text.replace(/\s+/gu, ' ').trim());
}

function cause(message: string): string {
	return singleLine(message).replace(KNOWN_PACKAGE_CAUSES, '');
}

function truncate(text: string, limit: number): string {
	return text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;
}

function errorCause(repository: FleetRepository): string {
	return cause(repository.reason ?? repository.problems[0]?.message ?? 'Scan incomplete.');
}

function groupedErrors(repositories: readonly FleetRepository[]): readonly string[] {
	const counts = new Map<string, number>();
	for (const repository of repositories) {
		const key = errorCause(repository);
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const groups = [...counts].sort(
		([leftKey, leftCount], [rightKey, rightCount]) => rightCount - leftCount || leftKey.localeCompare(rightKey, 'en'),
	);
	const width = Math.max(...groups.map(([, count]) => String(count).length));
	return [
		`Errors (${plural(repositories.length, 'repository', 'repositories')})`,
		...groups.map(([key, count]) => `  ${String(count).padStart(width)}  ${truncate(key, MAX_CAUSE_LENGTH)}`),
	];
}

function detailedErrors(repositories: readonly FleetRepository[]): readonly string[] {
	const lines = [`Errors (${plural(repositories.length, 'repository', 'repositories')})`];
	for (const repository of repositories) {
		lines.push(`  ${terminalLabel(repository.name)}`);
		const problems =
			repository.problems.length > 0 ? repository.problems : [{project: '.', message: repository.reason ?? 'Scan incomplete.'}];
		for (const {project, message} of problems) {
			lines.push(`    ${singleLine(project === '.' ? message : `${project}: ${message}`)}`);
		}
	}
	return lines;
}

function stats(report: FleetReport): readonly string[] {
	const entries: [string, number][] = [['Total repositories', report.repositories.length]];
	for (const status of STATUS_ORDER) {
		const count = report.repositories.filter((repository) => repository.status === status).length;
		if (count > 0) {
			entries.push([STATUS_LABELS[status], count]);
		}
	}
	const outdated = report.repositories.reduce((total, repository) => total + repository.totals.outdated, 0);
	const eligible = report.repositories.reduce((total, repository) => total + repository.totals.eligible, 0);
	entries.push(['Outdated dependencies', outdated], ['Eligible updates', eligible]);
	const labelWidth = Math.max(...entries.map(([label]) => label.length));
	const valueWidth = Math.max(...entries.map(([, value]) => String(value).length));
	return ['Summary', ...entries.map(([label, value]) => `  ${label.padEnd(labelWidth)}  ${String(value).padStart(valueWidth)}`)];
}

/** Renders the concise terminal result for a fleet check: errors, totals, and elapsed status. */
export function renderFleetSummary(report: FleetReport, options: FleetSummaryOptions): string {
	const errors = report.repositories.filter((repository) => repository.status === 'error');
	const incomplete = errors.length > 0;
	const elapsed = formatElapsed(options.elapsedMilliseconds);
	const sections = [
		[`${incomplete ? 'Scan incomplete after' : 'Scan completed in'} ${elapsed}`],
		...(errors.length === 0 ? [] : [options.detailed ? detailedErrors(errors) : groupedErrors(errors)]),
		stats(report),
	];
	return sections.map((lines) => lines.join('\n')).join('\n\n');
}
