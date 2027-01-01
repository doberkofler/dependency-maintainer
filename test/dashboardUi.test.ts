/// <reference lib="dom" />

import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {Script} from 'node:vm';

import {test} from 'vitest';

import {applyRepositoryFilters, compareRepositories} from '../src/browser/model.js';
import {
	isCliCompatible,
	payloadFor,
	selectableFindings,
	selectedPayloads,
	selectionKey,
	selectionFor,
	updateSelections,
	visibleCompatibleCount,
} from '../src/browser/selection.js';
import {renderFleetDashboard, renderLocalDashboard} from '../src/dashboard.js';
import {liveDashboardCapabilities} from '../src/dashboardModel.js';
import {type FleetRepository} from '../src/fleet.js';
import {
	type DashboardCapabilities,
	type DashboardFinding,
	type DashboardJob,
	type DashboardJobFailure,
	type DashboardProject,
	type DashboardRepository,
} from '../src/dashboardTypes.js';
import {renderWebDashboard} from '../src/webDashboard.js';
import {
	baseState,
	projectRows,
	renderProgress,
	renderRepository,
	renderRepositoryDetails,
	renderRepositoryOperationFor,
	renderRepositoryRow,
	renderTable,
	renderUpdateConfirmation,
} from './dashboardUiHarness.js';

function updateFinding(pkg: string, overrides: Partial<DashboardFinding> = {}): DashboardFinding {
	return {
		id: `.:dependencies:${pkg}`,
		project: '.',
		section: 'dependencies',
		package: pkg,
		declared: '^1.0.0',
		status: 'update',
		reason: 'Update the declaration and lockfile.',
		current: '1.0.0',
		latest: '2.0.0',
		target: '1.1.0',
		replacement: '^1.1.0',
		...overrides,
	};
}

function dashboardRepo(overrides: Partial<DashboardRepository> = {}): DashboardRepository {
	const findings = overrides.report?.findings ?? [updateFinding('ready-package'), updateFinding('manual-package', {status: 'manual'})];
	const report = {
		name: 'sample',
		url: 'https://github.com/owner/sample',
		localPath: '/work/sample',
		localKind: 'discovered' as const,
		localReady: true,
		private: false,
		archived: false,
		fork: false,
		defaultBranch: 'main',
		pushedAt: null,
		commit: null,
		latestRelease: null,
		checks: 'none' as const,
		deployment: null,
		status: 'updates' as const,
		reason: null,
		totals: {
			projects: 1,
			outdated: findings.length,
			eligible: findings.filter((finding) => finding.status === 'update').length,
			review: findings.filter((finding) => finding.status === 'manual' || finding.status === 'unsupported').length,
			blocked: 0,
			deferred: 0,
			linked: 0,
			unsupported: 0,
			problems: 0,
		},
		projects: [
			{
				path: '.',
				manager: 'pnpm',
				workspace: '.',
				lockfile: 'pnpm-lock.yaml',
				verify: ['pnpm', 'run', 'ci'],
				verifySource: 'ci' as const,
				verifyWarning: 'No "verify" script found; using the "ci" script.',
				status: 'supported' as const,
			},
		],
		findings,
		problems: [],
		warnings: [],
	};
	return {
		name: 'sample',
		url: 'https://github.com/owner/sample',
		localPath: '/work/sample',
		localKind: 'discovered',
		localReady: true,
		private: false,
		archived: false,
		fork: false,
		writable: true,
		git: {
			ready: true,
			state: 'ready',
			branch: 'main',
			upstream: 'origin/main',
			ahead: 0,
			behind: 0,
			staged: 0,
			modified: 0,
			untracked: 0,
			summary: '',
			reason: '',
			suggestion: '',
		},
		busy: false,
		scannedAt: null,
		releasesCheckedAt: '2026-12-31T10:15:00.000Z',
		deferRules: [],
		excludeRules: ['test/fixtures'],
		globalExcludeRules: [],
		configuration: null,
		...overrides,
		report: overrides.report === null ? null : {...report, ...overrides.report},
	};
}

test('shared components SSR repository details, findings, configuration, and copy controls', () => {
	const linked: DashboardFinding = {
		id: '.:dependencies:internal',
		project: '.',
		section: 'dependencies',
		package: 'internal-package',
		declared: 'workspace:*',
		status: 'linked',
		reason: 'Local package link.',
	};
	const repo = dashboardRepo({
		excludeRules: ['test/fixtures'],
		configuration: {
			localConfig: 'dependency-maintainer.config.json',
			description: 'Repository with intentional test fixtures.',
			skip: null,
			discovery: {value: {mode: 'workspace', respectGitignore: true, includeNestedRepositories: false}, origin: 'repository'},
			verify: {command: ['pnpm', 'run', 'verify'], origin: 'repository'},
			verifyByProject: [],
			verifyIgnored: false,
			excludes: [{pattern: 'test/fixtures/local', origin: 'repository'}],
			defers: [{rule: {package: 'typescript', to: '>=7', reason: 'Wait for tooling.'}, origin: 'repository'}],
			acknowledgements: [
				{
					rule: {package: 'xlsx', declared: 'https://cdn.example/xlsx.tgz', reason: 'Official CDN distribution.'},
					origin: 'repository',
				},
			],
		},
		report: {
			...dashboardRepo().report!,
			status: 'error',
			findings: [updateFinding('ready-package'), linked, updateFinding('manual-package', {status: 'manual'})],
			problems: [
				{
					project: 'test/fixtures/one',
					code: 'unsupported-manager',
					message: 'No npm or pnpm manager evidence.',
					severity: 'error',
					suggestion: 'Check package.json.',
				},
				{
					project: 'test/fixtures/two',
					code: 'unsupported-manager',
					message: 'No npm or pnpm manager evidence.',
					severity: 'error',
					suggestion: '',
				},
			],
		},
	});
	const html = renderRepository(repo);
	assert.match(html, /class="repository-detail" data-repository="sample"/);
	assert.match(html, /data-action="refresh" data-repository="sample"/);
	assert.match(html, /Check for new releases/);
	assert.match(html, /Last checked for new releases: 2026-12-31 10:15 UTC/);
	assert.match(html, /data-action="update-repo" data-repository="sample"/);
	assert.match(html, /data-action="changes" data-repository="sample"/);
	assert.match(html, /Copy AI prompt for selected updates in sample/);
	assert.match(html, /Copy CLI commands \(--apply: update, commit &amp; push\)/);
	assert.match(
		html,
		/class="copyable copyable-path"><code>\/work\/sample<\/code><button type="button" class="copy-control" data-action="copy-value" data-copy-value="\/work\/sample"/,
	);
	assert.match(
		html,
		/class="copyable copyable-url"><a href="https:\/\/github.com\/owner\/sample" target="_blank" rel="noreferrer">https:\/\/github.com\/owner\/sample<svg/,
	);
	assert.match(html, /Scan incomplete \(2 blocking diagnostics\)/);
	assert.match(html, /No npm or pnpm manager evidence\..*2 locations/);
	assert.match(html, /Review exclusion…/);
	assert.match(html, /Manage exclusions/);
	assert.match(html, /fallback auto-detected from ci script/);
	assert.match(html, /Effective configuration/);
	assert.match(html, /test\/fixtures\/local<\/code>.*?<span class="scope-badge">Repository config<\/span>/);
	assert.match(html, /typescript<\/code>.*?deferred to.*?<code>&gt;=7<\/code>/);
	assert.match(html, /xlsx<\/code>.*?Official CDN distribution\..*?<span class="scope-badge">Repository<\/span>/);
	assert.match(html, /Show linked dependencies \(1\)/);
	assert.match(html, /1 linked hidden/);
	assert.doesNotMatch(html, /internal-package/);
	const selected = new Map([
		[
			selectionKey('sample', '.:dependencies:ready-package', '1.1.0'),
			selectionFor(repo, updateFinding('ready-package') as DashboardFinding & {readonly status: 'update'}),
		],
	]);
	selected.set(
		selectionKey('sample', '.:dependencies:manual-package', '1.1.0'),
		selectionFor(repo, updateFinding('manual-package', {status: 'manual'}) as DashboardFinding & {readonly status: 'manual'}),
	);
	const rowHtml = renderRepositoryRow(repo);
	assert.doesNotMatch(rowHtml, /Last checked for new releases/);
	assert.doesNotMatch(rowHtml, /repo-release-check/);
	const privateRowHtml = renderRepositoryRow(dashboardRepo({private: true}));
	assert.match(privateRowHtml, /class="repo-lock" title="Private repository"/);
	assert.match(privateRowHtml, /class="visually-hidden">Private<\/span>/);
	const selectedHtml = renderTable([repo], [], {selected});
	assert.match(selectedHtml, /class="repo-select"[^>]*checked=""/);
	const selectedDetail = renderRepository(repo, [], {selected});
	assert.match(selectedDetail, /class="update-select"[^>]*checked=""/);
	assert.match(selectedDetail, /class="repo-select"[^>]*checked=""/);
});

test('repository rendering covers blocked, skipped, multi-project, acknowledged, and pending states', () => {
	const base = dashboardRepo();
	const blockedGit = {
		ready: false,
		state: 'ahead',
		branch: 'main',
		upstream: 'origin/main',
		ahead: 1,
		behind: 0,
		staged: 0,
		modified: 0,
		untracked: 0,
		summary: '1 unpushed commit',
		reason: 'Branch main has 1 unpushed commit relative to origin/main.',
		suggestion: 'Push or reconcile it first.',
	};
	const blocked = dashboardRepo({git: blockedGit, report: {...base.report!, problems: [], findings: [updateFinding('ready-package')]}});
	const blockedRow = renderRepositoryRow(blocked);
	assert.match(blockedRow, /Updates available/);
	assert.match(blockedRow, /class="git-status git-status-blocked"[^>]*>1 unpushed<\/span>/);
	assert.match(blockedRow, /class="repo-select"[^>]*disabled=""/);
	assert.equal(updateSelections(baseState({repositories: [blocked]}), liveDashboardCapabilities).length, 0);
	const blockedDetail = renderRepository(blocked);
	assert.match(blockedDetail, /Automatic updates temporarily unavailable/);
	assert.match(blockedDetail, /Local updates blocked/);
	assert.match(blockedDetail, /Update repository<\/button>/);
	assert.match(blockedDetail, /title="Branch main has 1 unpushed commit/);

	const skipped = dashboardRepo({
		configuration: {
			localConfig: null,
			description: null,
			skip: {reason: 'Configuration only.', origin: 'repository'},
			discovery: {value: {mode: 'auto', respectGitignore: true, includeNestedRepositories: false}, origin: 'global'},
			verify: {command: null, origin: 'default'},
			verifyByProject: [],
			verifyIgnored: false,
			excludes: [],
			defers: [],
			acknowledgements: [],
		},
		report: {...base.report!, status: 'skipped', reason: 'Configuration only.', problems: [], findings: []},
	});
	const skippedHtml = renderRepository(skipped);
	assert.match(skippedHtml, />Skipped</);
	assert.match(skippedHtml, /data-action="refresh" data-repository="sample"/);
	assert.doesNotMatch(skippedHtml, /data-action="refresh" data-repository="sample" disabled/);

	const project: DashboardProject = {
		path: 'packages/app',
		manager: 'pnpm',
		workspace: '.',
		lockfile: 'pnpm-lock.yaml',
		verify: ['pnpm', 'run', 'verify'],
		verifySource: 'verify',
		status: 'supported',
	};
	const multi = dashboardRepo({
		name: 'actionable-sample',
		report: {
			...base.report!,
			projects: [...base.report!.projects, project],
			findings: [
				...base.report!.findings,
				updateFinding('app-package', {id: 'packages/app:dependencies:app-package', project: 'packages/app'}),
			],
		},
	});
	assert.match(renderRepositoryRow(multi), /class="project-toggle"[^>]*aria-expanded="false"/);
	assert.equal(projectRows(multi), '');
	const expanded = new Map([['actionable-sample', true]]);
	assert.match(
		projectRows(multi, {projectExpansion: expanded}),
		/class="project-row" data-repository="actionable-sample" data-project="packages\/app"/,
	);
	assert.match(renderRepositoryRow(multi), /class="project-toggle"[^>]*aria-expanded="false"/);

	const acknowledged = dashboardRepo({
		report: {
			...base.report!,
			status: 'clean',
			findings: [updateFinding('xlsx', {status: 'acknowledged', reason: 'Official CDN distribution.'})],
		},
	});
	assert.match(renderRepository(acknowledged), /<span class="action action-acknowledged">Acknowledged<\/span>/);
	const pending = dashboardRepo({report: null});
	assert.match(renderRepositoryRow(pending), /Not scanned/);
	assert.doesNotMatch(renderRepository(pending), /<details open/);
});

test('operations, failures, live progress, and update confirmations render comprehensive details', () => {
	const repo = dashboardRepo();
	const failure: DashboardJobFailure = {
		repository: 'sample',
		message: 'pnpm run verify exited with 1.\nstdout diagnostic: oxlint rule failed',
		stage: 'verification',
		failedCommand: 'pnpm run verify',
		exitCode: 1,
		output: 'stdout diagnostic',
		outputTruncated: false,
		logs: ['! sample: pnpm run exited with 1.'],
		logsTruncated: true,
		selections: [],
		workingCopy: {
			path: '/work/sample',
			ready: true,
			kind: 'discovered',
			git: {
				ready: false,
				state: 'uncommitted',
				branch: 'main',
				upstream: 'origin/main',
				ahead: 0,
				behind: 0,
				staged: 0,
				modified: 1,
				untracked: 0,
				summary: '1 uncommitted change',
				reason: 'Working tree has 1 uncommitted change.',
				suggestion: 'Commit or stash them first.',
			},
			files: ['package.json'],
			diff: 'diff --git a/package.json b/package.json\n-pkg ^1.0.0\n+pkg ^1.1.0',
			diffTruncated: false,
		},
		environment: {platform: 'darwin', nodeVersion: 'v26.0.0', packageManager: 'pnpm'},
	};
	const failedJob: DashboardJob = {
		id: 'job-failed',
		kind: 'update',
		label: 'Update package in sample',
		status: 'failed',
		repositoryNames: ['sample'],
		findingIds: [],
		createdAt: '2026-12-30T08:00:00.000Z',
		startedAt: '2026-12-30T08:00:01.000Z',
		finishedAt: '2026-12-30T08:00:02.000Z',
		progress: {completed: 1, total: 1, current: null, active: []},
		message: 'Updated 0 dependencies; 1 repository(ies) failed.',
		logs: ['! sample: pnpm run exited with 1.'],
		logsTruncated: true,
		failures: [failure],
		result: {updated: 0, changedFiles: [], failures: [failure]},
		refresh: null,
	};
	const failed = renderRepositoryDetails(repo, [failedJob]);
	assert.match(failed, /class="repository-operation operation-failed"/);
	assert.match(failed, /<pre>stdout diagnostic: oxlint rule failed<\/pre>/);
	assert.match(failed, /data-action="retry-job" data-job="job-failed"/);
	assert.match(failed, /data-action="diagnose-failure" data-job="job-failed" data-repository="sample"/);
	assert.match(failed, /Operation logs \(1\)/);
	assert.match(failed, /data-action="copy-logs".*?data-job="job-failed" data-repository="sample"/);
	assert.match(failed, /Logs are truncated; unavailable earlier lines are not shown\./);

	const succeeded = renderRepositoryOperationFor(repo, [
		{
			...failedJob,
			id: 'job-succeeded',
			status: 'succeeded',
			message: 'Updated 1 dependencies.',
			failures: [],
			logs: ['sample: updated ready-package 1.0.0 -> 1.1.0'],
			result: {updated: 1, changedFiles: [{repository: 'sample', path: 'package-lock.json'}], failures: []},
		},
	]);
	assert.match(succeeded, /class="repository-operation operation-succeeded"/);
	assert.match(succeeded, /Changed: .*?<code>package-lock\.json<\/code>/);
	assert.doesNotMatch(succeeded, /data-action="retry-job"/);

	const active = renderRepositoryOperationFor(repo, [
		{...failedJob, id: 'job-active', status: 'running', result: null, finishedAt: null, message: 'Updating sample...'},
	]);
	assert.match(active, /<progress max="1" value="1"/);
	assert.match(active, /data-action="cancel-job" data-job="job-active"/);
	assert.doesNotMatch(
		renderRepositoryOperationFor(repo, [
			{...failedJob, id: 'initial', kind: 'refresh', label: 'Initial refresh', status: 'succeeded', result: null},
		]),
		/class="repository-operation/,
	);

	const startedAt = new Date(Date.now() - 12_000).toISOString();
	const progressJob: DashboardJob = {
		id: 'job-1',
		kind: 'refresh',
		label: 'Initial refresh',
		status: 'running',
		repositoryNames: ['alpha', 'beta'],
		findingIds: [],
		createdAt: startedAt,
		startedAt,
		finishedAt: null,
		progress: {completed: 1, total: 2, current: 'beta', active: ['beta']},
		message: 'Refreshing beta...',
		logs: [],
		logsTruncated: false,
		failures: [],
		result: null,
		refresh: null,
	};
	const progress = renderProgress(progressJob);
	assert.match(progress, /1 \/ 2 repositories · 50%/);
	assert.match(progress, /Elapsed <span class="elapsed"[^>]*>1[23]s<\/span>/);
	assert.match(progress, /Currently scanning: beta/);
	assert.match(progress, /data-action="cancel-job"/);
	assert.match(progress, /<details class="operation-details" data-detail-key="operation:job-1">/);
	const updateProgress = renderProgress({
		...progressJob,
		kind: 'update',
		logs: Array.from({length: 12}, (_, index) => `alpha: line-${String(index + 1).padStart(2, '0')}`),
		logsTruncated: false,
	});
	assert.match(updateProgress, /aria-label="Live command output"/);
	assert.doesNotMatch(updateProgress, /line-01|line-02/);
	assert.match(updateProgress, /line-03/);
	assert.match(updateProgress, /line-12/);

	const confirmation = renderUpdateConfirmation(baseState({repositories: [repo]}), [
		{repository: 'sample', id: '.:dependencies:ready-package', target: '1.1.0', status: 'update'},
	]);
	assert.match(confirmation, /committed as <code>chore\(deps\): update dependencies<\/code> and pushed/);
	assert.match(confirmation, /branch <code>main<\/code>/);
	assert.match(confirmation, /push fails after a verified commit, that commit remains local for retry/);
	assert.doesNotMatch(confirmation, /remain uncommitted|temporary copy/i);
});

test('table rendering, filters, sorting, and selection helpers preserve scoped behavior', () => {
	const base = dashboardRepo();
	const alpha = dashboardRepo({
		name: 'alpha-ready',
		report: {...base.report!, findings: [updateFinding('pkg-a')]},
	});
	const beta = dashboardRepo({name: 'beta-clean', report: {...base.report!, status: 'clean', findings: []}});
	const hiddenTable = renderTable([alpha, beta], ['release', 'git']);
	assert.match(hiddenTable, /<table class="repo-table hide-release hide-git">/);
	assert.match(
		hiddenTable,
		/aria-sort="ascending"><button type="button" class="sort-button" data-action="sort" data-sort="name">Repository \/ Project<span class="sort-indicator" aria-hidden="true">↑<\/span>/,
	);
	assert.match(hiddenTable, /class="sort-button" data-action="sort" data-sort="updates"/);
	assert.doesNotMatch(hiddenTable, />Details<\/button>/);

	const state = baseState({repositories: [alpha, beta]});
	assert.deepEqual(
		applyRepositoryFilters(state, {query: 'alpha', status: 'all', git: 'all', showInactive: false}, () => true).map((repo) => repo.name),
		['alpha-ready'],
	);
	const sorted = applyRepositoryFilters(state, {query: '', status: 'all', git: 'all', showInactive: false}, () => true).sort(
		(left, right) => compareRepositories(left, right, 'updates', 'desc'),
	);
	assert.deepEqual(
		sorted.map((repo) => repo.name),
		['alpha-ready', 'beta-clean'],
	);

	const finding = alpha.report!.findings[0]!;
	assert.equal(selectableFindings(alpha, liveDashboardCapabilities).length, 1);
	assert.equal(isCliCompatible(state, liveDashboardCapabilities, alpha, finding), true);
	assert.equal(visibleCompatibleCount(state, liveDashboardCapabilities, [alpha, beta]), 1);
	const selected = new Map([
		[selectionKey('alpha-ready', finding.id, '1.1.0'), selectionFor(alpha, finding as DashboardFinding & {status: 'update'})],
	]);
	assert.equal(selectedPayloads(state, selected).length, 1);
	assert.ok(payloadFor(state, selected.values().next().value!));
	assert.equal(renderTable([alpha, beta], [], {selected}).includes('checked=""'), true);

	const staticCapabilities: DashboardCapabilities = {
		...liveDashboardCapabilities,
		refreshRepositories: false,
		applyUpdates: false,
		inspectChanges: false,
		manageExclusions: false,
		diagnoseFailedOperation: false,
	};
	assert.equal(isCliCompatible(state, staticCapabilities, alpha, finding), true);
});

test('fleet and local reports support interactive React markup and JavaScript-free SSR output', () => {
	const repo = dashboardRepo({
		configuration: {
			localConfig: 'dependency-maintainer.config.json',
			description: 'Fixture repository.',
			skip: null,
			discovery: {value: {mode: 'auto', respectGitignore: true, includeNestedRepositories: false}, origin: 'repository'},
			verify: {command: ['pnpm', 'run', 'verify'], origin: 'repository'},
			verifyByProject: [],
			verifyIgnored: false,
			excludes: [],
			defers: [],
			acknowledgements: [],
		},
	});
	const fleet = {
		version: 1 as const,
		generatedAt: '2026-12-30T08:37:21.221Z',
		owner: 'fleet-owner',
		repositories: [repo.report as unknown as FleetRepository],
	};
	const interactive = renderFleetDashboard(fleet);
	assert.match(interactive, /id="dashboard-root"/);
	assert.match(interactive, /<table class="repo-table">/);
	assert.match(interactive, /<script>[\s\S]*hydrateRoot/);
	assert.doesNotMatch(interactive, /<script>[\s\S]*<script>[\s\S]*<\/script>[\s\S]*<\/script>/);
	const script = interactive.slice(interactive.indexOf('<script>\n') + '<script>\n'.length, interactive.lastIndexOf('</script>'));
	assert.doesNotThrow(() => new Script(script));
	const bundle = readFileSync('dist/dashboardClient.bundle.js', 'utf8');
	assert.ok(bundle.length < 1_000_000, `bundle is ${String(bundle.length)} bytes`);
	assert.match(bundle, /hydrateRoot/);

	const staticHtml = renderFleetDashboard(fleet, {interactive: false});
	assert.doesNotMatch(staticHtml, /<script|<script/);
	assert.doesNotMatch(staticHtml, /dashboard-data/);
	assert.match(staticHtml, /class="repository-row" data-repository="sample"/);
	assert.match(staticHtml, /Offline report/);
	assert.match(staticHtml, /Copy CLI commands \(--apply: update, commit &amp; push\)/);

	const local = renderLocalDashboard(
		{
			version: 1,
			projects: [{path: '.', manager: 'npm', workspace: '.', lockfile: 'package-lock.json', verify: ['npm', 'run', 'verify']}],
			findings: [updateFinding('local-package')],
			problems: [],
		},
		'/work/sample-repo',
		{interactive: false},
	);
	assert.doesNotMatch(local, /id="repo-search"/);
	assert.match(local, /class="repository-row" data-repository="sample-repo"/);
	assert.doesNotMatch(local, /<script/);
	assert.match(renderWebDashboard('token'), /data-heading="Dependency maintainer"/);
});
