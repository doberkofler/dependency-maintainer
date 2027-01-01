import {
	type DashboardCapabilities,
	type DashboardFleetStatus as FleetStatus,
	type DashboardFinding as Finding,
	type DashboardProject as FleetProject,
	type DashboardSection as Section,
	type DashboardWorkingCopyKind as WorkingCopyKind,
} from './dashboardTypes.js';

export type {DashboardCapabilities} from './dashboardTypes.js';

/** Minimal repository data required to build a copied CLI or prompt selection. */
export type DashboardSelectionRepository = {
	readonly name: string;
	readonly url: string;
	readonly localPath: string | null;
	readonly localKind?: WorkingCopyKind | undefined;
	readonly localReady?: boolean | undefined;
	readonly cloneUrl?: string | undefined;
	readonly defaultBranch?: string | undefined;
};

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

export const liveDashboardCapabilities: DashboardCapabilities = {
	observeJobs: true,
	refreshRepositories: true,
	applyUpdates: true,
	inspectChanges: true,
	manageExclusions: true,
	copyPromptAndCommands: true,
	copyAnyValue: true,
	diagnoseFailedOperation: true,
	selectFindings: true,
	filterRepositories: true,
};

export const staticLocalDashboardCapabilities: DashboardCapabilities = {
	observeJobs: false,
	refreshRepositories: false,
	applyUpdates: false,
	inspectChanges: false,
	manageExclusions: false,
	copyPromptAndCommands: true,
	copyAnyValue: true,
	diagnoseFailedOperation: false,
	selectFindings: true,
	filterRepositories: false,
};

export const staticFleetDashboardCapabilities: DashboardCapabilities = {
	...staticLocalDashboardCapabilities,
	filterRepositories: true,
};

export const statusLabels: Record<FleetStatus, string> = {
	updates: 'Updates available',
	review: 'Needs review',
	clean: 'Up to date',
	unsupported: 'No npm/pnpm project',
	skipped: 'Skipped',
	error: 'Scan incomplete',
};

export const findingLabels: Record<Finding['status'], string> = {
	update: 'Update',
	manual: 'Review',
	blocked: 'Waiting for compatibility',
	deferred: 'Deferred',
	linked: 'Linked',
	unsupported: 'Unsupported',
	acknowledged: 'Acknowledged',
};

export const sectionLabels: Record<Section, string> = {
	dependencies: 'Prod',
	devDependencies: 'Dev',
	optionalDependencies: 'Optional',
	peerDependencies: 'Peer',
};

export const jobStatusLabels: Record<string, string> = {
	queued: 'Queued',
	running: 'Running',
	succeeded: 'Succeeded',
	failed: 'Failed',
	cancelled: 'Cancelled',
};

export const statusColors: Record<FleetStatus, string> = {
	updates: '#9a6700',
	review: '#9a6700',
	clean: '#1a7f37',
	unsupported: '#57606a',
	skipped: '#57606a',
	error: '#cf222e',
};

export function escapeHtml(text: string): string {
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function shellQuote(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

export function timestamp(value: string): string {
	return `${value.replace('T', ' ').slice(0, 16)} UTC`;
}

export function shortDate(value: string | null): string {
	return value === null ? '—' : value.slice(0, 10);
}

export function isSelectableFinding(finding: Finding): finding is Finding & {readonly status: 'update' | 'manual'} {
	return finding.status === 'update' || finding.status === 'manual';
}

export function findingLine(finding: Finding): string {
	const versions = [
		`declared ${finding.declared}`,
		`locked ${finding.current ?? 'unknown'}`,
		`latest ${finding.latest ?? 'unknown'}`,
		...(finding.target === undefined ? [] : [`target ${finding.target}`]),
	].join(', ');
	return `- ${finding.package} (${sectionLabels[finding.section]}): ${versions}. ${finding.reason}`;
}

export function findingDetailRows(finding: Finding): readonly (readonly [string, string])[] {
	return [
		['Finding ID', finding.id],
		['Declared', finding.declared],
		['Locked', finding.current ?? '—'],
		['Latest', finding.latest ?? '—'],
		...(finding.target === undefined ? [] : [[finding.status === 'update' ? 'Target' : 'Candidate', finding.target] as const]),
		...(finding.replacement === undefined ? [] : [['Replacement', finding.replacement] as const]),
	];
}

export function versionSummaryParts(finding: Finding): {readonly primary: string; readonly secondary: string} {
	if (finding.current === undefined && finding.latest === undefined) {
		return {primary: escapeHtml(finding.declared), secondary: ''};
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
	return {
		primary: `<span class="version">${escapeHtml(current)} → ${escapeHtml(destination)}</span>`,
		secondary,
	};
}

export function versionSummary(finding: Finding): string {
	const {primary, secondary} = versionSummaryParts(finding);
	return `${primary}${secondary}`;
}

export function projectLockfile(project: FleetProject): string | null {
	if (project.lockfile === null) {
		return null;
	}
	return project.workspace === '.' || project.workspace === null ? project.lockfile : `${project.workspace}/${project.lockfile}`;
}

export function verificationLines(project: FleetProject | undefined): string[] {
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

export function selectionPayload(
	repository: DashboardSelectionRepository,
	project: FleetProject | undefined,
	finding: Finding & {readonly status: 'update' | 'manual'},
	line: string,
): DashboardSelection {
	const cloneUrl = repository.cloneUrl ?? (repository.url === '' ? undefined : `${repository.url.replace(/\/$/u, '')}.git`);
	const defaultBranch = repository.defaultBranch ?? '';
	return {
		repository: repository.name,
		repositoryUrl: repository.url,
		localPath: repository.localPath,
		...(repository.localKind === undefined ? {} : {localKind: repository.localKind}),
		localReady: repository.localReady ?? repository.localPath !== null,
		...(cloneUrl === undefined ? {} : {cloneUrl}),
		...(defaultBranch === '' ? {} : {branch: defaultBranch}),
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

/** Explains the effect of every copied update command. */
export const dashboardCommandsHeader =
	'# dependency-maintainer update --apply: updates the selected dependency inputs, verifies the changed projects, commits the verified changes as "chore(deps): update dependencies", and pushes each repository’s current branch.';

/**
 * Builds one dependency-maintainer update command per selected local repository.
 *
 * The copied text starts with a header stating the update, commit, and push
 * effects of `--apply`. Returns null when any selected finding cannot be
 * applied by the CLI.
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
	return `${dashboardCommandsHeader}\n${lines.join('\n')}`;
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

export function dashboardTotals(report: {
	readonly repositories: readonly {readonly findings: readonly Finding[]; readonly status: FleetStatus}[];
}): {
	readonly updates: number;
	readonly review: number;
	readonly blocked: number;
	readonly errors: number;
} {
	const findings = report.repositories.flatMap((repository) => repository.findings);
	return {
		updates: findings.filter(({status}) => status === 'update').length,
		review: findings.filter(({status}) => status === 'manual' || status === 'unsupported').length,
		blocked: findings.filter(({status}) => status === 'blocked').length,
		errors: report.repositories.filter(({status}) => status === 'error').length,
	};
}
