import {apply} from './apply.js';
import {type Config} from './config.js';
import {blockingProblems, discover} from './project.js';
import {isUpdate, scan, type Update} from './scan.js';

export type UpdateSelection = {readonly id: string; readonly target?: string};

export type RepositoryUpdateOptions = {
	readonly root: string;
	readonly config: Config;
	readonly selections: readonly UpdateSelection[];
	readonly signal: AbortSignal;
	readonly defaultMinimumReleaseAge?: number;
	readonly onOutput?: (line: string) => void;
	readonly gitConfig?: readonly string[];
};

export type RepositoryUpdateResult = {
	readonly changed: readonly string[];
	readonly updates: readonly Update[];
};

/**
 * Rescans a local checkout, validates the selected targets, and applies only
 * those updates after staging and verification succeed.
 */
export async function updateRepository(options: RepositoryUpdateOptions): Promise<RepositoryUpdateResult> {
	if (options.selections.length === 0) {
		throw new Error('No dependency updates were selected.');
	}
	const inventory = await discover(options.root, options.config);
	const report = await scan(
		inventory,
		undefined,
		options.config,
		options.signal,
		options.defaultMinimumReleaseAge === undefined ? {} : {defaultMinimumReleaseAge: options.defaultMinimumReleaseAge},
	);
	if (blockingProblems(report.problems).length > 0) {
		throw new Error('Repository scan is incomplete; no updates were applied.');
	}
	const seen = new Set<string>();
	const updates: Update[] = [];
	for (const selection of options.selections) {
		if (seen.has(selection.id)) {
			throw new Error(`Duplicate selection: ${selection.id}.`);
		}
		seen.add(selection.id);
		const finding = report.findings.find((item) => item.id === selection.id);
		if (!finding) {
			throw new Error(`Selection is stale: ${selection.id} is no longer available. Refresh the repository and try again.`);
		}
		if (!isUpdate(finding)) {
			throw new Error(`Selection is stale: ${selection.id} is no longer an eligible update. Refresh the repository and try again.`);
		}
		if (selection.target !== undefined && finding.target !== selection.target) {
			throw new Error(
				`Selection is stale: ${selection.id} target changed from ${selection.target ?? 'unknown'} to ${finding.target}. Refresh the repository and try again.`,
			);
		}
		updates.push(finding);
	}
	const changed = await apply(options.root, inventory.projects, updates, options.signal, options.onOutput, options.gitConfig);
	return {changed, updates};
}
