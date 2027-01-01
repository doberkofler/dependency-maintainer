import {strict as assert} from 'node:assert';
import {Script} from 'node:vm';

import {test} from 'vitest';

import {
	dashboardCliBlockReason,
	dashboardCommands,
	dashboardPrompt,
	localDashboardRepository,
	renderFleetDashboard,
	renderLocalDashboard,
	type DashboardSelection,
} from '../src/dashboard.js';
import {
	dashboardCommandsHeader,
	dashboardTotals,
	findingDetailRows,
	findingLabels,
	findingLine,
	isSelectableFinding,
	projectLockfile,
	selectionPayload,
	staticFleetDashboardCapabilities,
	staticLocalDashboardCapabilities,
	statusLabels,
	verificationLines,
	versionSummaryParts,
	type DashboardCapabilities,
} from '../src/dashboardModel.js';
import {repositoryStatus, type FleetReport, type FleetRepository} from '../src/fleet.js';
import {problem} from '../src/project.js';
import {type Finding, type Report} from '../src/scan.js';

function repository(overrides: Partial<FleetRepository> & Pick<FleetRepository, 'name' | 'status'>): FleetRepository {
	return {
		url: `https://github.example/fleet-owner/${overrides.name}`,
		localPath: null,
		private: false,
		archived: false,
		fork: false,
		defaultBranch: 'main',
		pushedAt: null,
		commit: null,
		latestRelease: null,
		checks: 'none',
		deployment: null,
		reason: null,
		totals: {projects: 0, outdated: 0, eligible: 0, review: 0, blocked: 0, deferred: 0, linked: 0, unsupported: 0, problems: 0},
		projects: [],
		findings: [],
		problems: [],
		warnings: [],
		...overrides,
	};
}

function finding(overrides: Partial<Finding> & Pick<Finding, 'id' | 'package' | 'status'>): Finding {
	return {
		project: '.',
		section: 'devDependencies',
		declared: '^1.0.0',
		current: '1.0.0',
		latest: '2.0.0',
		reason: 'Update the declaration and lockfile.',
		...overrides,
	};
}

function selection(overrides: Partial<DashboardSelection> = {}): DashboardSelection {
	return {
		repository: 'sample-repo',
		repositoryUrl: 'https://github.example/fleet-owner/sample-repo',
		localPath: '/work/sample-repo',
		project: '.',
		manager: 'npm',
		workspace: '.',
		lockfile: 'package-lock.json',
		verification: ["- 'npm' 'run' 'verify'"],
		package: 'alpha',
		section: 'devDependencies',
		declared: '^1.0.0',
		current: '1.0.0',
		latest: '2.0.0',
		target: '1.1.0',
		status: 'update',
		reason: 'Update the declaration and lockfile.',
		id: '.:devDependencies:alpha',
		line: '- alpha (Dev): declared ^1.0.0, locked 1.0.0, latest 2.0.0, target 1.1.0. Update the declaration and lockfile.',
		cliEligible: true,
		...overrides,
	};
}

type EmbeddedPayload = {
	readonly capabilities: DashboardCapabilities;
	readonly state: {
		readonly version: number;
		readonly owner: string;
		readonly root: string;
		readonly generatedAt: string;
		readonly repositories: readonly {
			readonly name: string;
			readonly url: string;
			readonly localPath: string | null;
			readonly localKind: string | null;
			readonly localReady: boolean;
			readonly configuration: unknown;
			readonly report: FleetRepository;
		}[];
		readonly jobs: readonly unknown[];
	};
};

function embeddedPayload(html: string): EmbeddedPayload {
	const match = html.match(/<script type="application\/json" id="dashboard-data">([\s\S]*?)<\/script>/);
	assert(match?.[1], 'embedded dashboard state is missing');
	return JSON.parse(match[1]) as EmbeddedPayload;
}

function staticMarkup(html: string): string {
	const index = html.indexOf('<script type="application/json"');
	assert.notEqual(index, -1);
	return html.slice(0, index);
}

function clientScript(html: string): string {
	const start = html.lastIndexOf('<script>');
	const end = html.lastIndexOf('</script>');
	assert(start >= 0 && end > start);
	return html.slice(start + '<script>'.length, end);
}

test('dashboardPrompt groups selected findings by repository and project', () => {
	const prompt = dashboardPrompt([
		selection(),
		selection({
			package: '@scope/manual',
			section: 'dependencies',
			status: 'manual',
			target: null,
			reason: 'Prerelease target or unsupported declaration change.',
			line: '- @scope/manual (Prod): declared ^1.0.0, locked 1.0.0, latest 2.0.0. Prerelease target or unsupported declaration change.',
		}),
		selection({
			repository: 'other-repo',
			repositoryUrl: 'https://github.example/fleet-owner/other-repo',
			localPath: null,
			project: 'packages/web',
			manager: 'pnpm',
			workspace: '.',
			lockfile: 'pnpm-lock.yaml',
			verification: ['- Run the project’s configured checks.'],
			package: 'beta',
			id: 'packages/web:dependencies:beta',
			line: '- beta (Prod): declared 1.0.0, locked 1.0.0, latest 2.0.0, target 1.1.0. Update.',
		}),
	]);
	assert.match(prompt, /^Work in the local checkouts of the repositories below\./);
	assert.match(prompt, /Repository: sample-repo \(https:\/\/github\.example\/fleet-owner\/sample-repo\)/);
	assert.match(prompt, /Working directory: \/work\/sample-repo/);
	assert.match(prompt, /Project: \. \(npm; workspace root \.\)/);
	assert.match(prompt, /Lockfile: package-lock\.json/);
	assert.match(prompt, /Update these targets:\n- alpha \(Dev\): declared \^1\.0\.0, locked 1\.0\.0, latest 2\.0\.0, target 1\.1\.0/);
	assert.match(prompt, /Handle these targets with manual review:\n- @scope\/manual \(Prod\)/);
	assert.match(prompt, /Local verification:\n- 'npm' 'run' 'verify'/);
	assert.match(prompt, /Repository: other-repo/);
	assert.match(prompt, /Working directory: not configured; locate the local checkout/);
	assert.match(prompt, /Project: packages\/web \(pnpm; workspace root \.\)/);
	assert.match(prompt, /Lockfile: pnpm-lock\.yaml/);
	assert.match(prompt, /Preserve unrelated edits\. Do not commit unless requested/);
	const localPrompt = dashboardPrompt([selection({repositoryUrl: ''})]);
	assert.match(localPrompt, /Repository: sample-repo\n/);
	assert.doesNotMatch(localPrompt, /Repository: sample-repo \(/);
});

test('dashboardPrompt handles projects without a known manager or lockfile', () => {
	const prompt = dashboardPrompt([
		selection({
			manager: null,
			workspace: null,
			lockfile: null,
			verification: [],
			project: 'packages/unknown',
		}),
	]);
	assert.match(prompt, /Project: packages\/unknown \(unknown package manager; workspace root packages\/unknown\)/);
	assert.match(prompt, /Lockfile: none detected/);
	assert.match(prompt, /Local verification:\n(?!-)/);
});

test('dashboardCommands groups compatible selections by local repository and quotes shell arguments', () => {
	assert.equal(
		dashboardCommands([
			selection({localPath: "/work/bob's repo", id: '.:devDependencies:alpha'}),
			selection({localPath: "/work/bob's repo", id: '.:devDependencies:gamma', package: 'gamma'}),
			selection({localPath: '/work/other', id: '.:dependencies:beta', package: 'beta'}),
		]),
		[
			dashboardCommandsHeader,
			"dependency-maintainer update --root '/work/bob'\\''s repo' '.:devDependencies:alpha' '.:devDependencies:gamma' --apply",
			"dependency-maintainer update --root '/work/other' '.:dependencies:beta' --apply",
		].join('\n'),
	);
});

test('dashboardCommandsHeader states the --apply update, commit, and push side effects', () => {
	assert.match(dashboardCommandsHeader, /--apply/);
	assert.match(dashboardCommandsHeader, /updates the selected dependency inputs/);
	assert.match(dashboardCommandsHeader, /commits the verified changes/);
	assert.match(dashboardCommandsHeader, /pushes each repository’s current branch/);
});

test('dashboardCommands rejects manual, unmapped, ineligible, and empty selections', () => {
	assert.equal(dashboardCommands([]), null);
	assert.equal(dashboardCommands([selection({status: 'manual'})]), null);
	assert.equal(dashboardCommands([selection({localPath: null, cliEligible: false})]), null);
	assert.equal(dashboardCommands([selection({cliEligible: false})]), null);
});

test('dashboardCommands prepares a pending managed working copy before updating', () => {
	const managedPath = '/work/fleet/.dependency-maintainer/workspaces/owner/sample-repo';
	assert.equal(
		dashboardCommands([
			selection({
				localPath: managedPath,
				localKind: 'managed',
				localReady: false,
				cloneUrl: 'https://github.com/owner/sample-repo.git',
				branch: 'main',
			}),
		]),
		[
			dashboardCommandsHeader,
			`mkdir -p '/work/fleet/.dependency-maintainer/workspaces/owner' && (test -d '${managedPath}/.git' || git clone --single-branch --branch 'main' 'https://github.com/owner/sample-repo.git' '${managedPath}') && dependency-maintainer update --root '${managedPath}' '.:devDependencies:alpha' --apply`,
		].join('\n'),
	);
});

test('dashboardCliBlockReason names manual-review packages and missing working copies', () => {
	assert.match(dashboardCliBlockReason([]), /Select updates/);
	assert.equal(
		dashboardCliBlockReason([
			selection(),
			selection({package: 'oxfmt', status: 'manual', cliEligible: false}),
			selection({package: 'knip', status: 'manual', cliEligible: false}),
		]),
		'CLI copy is unavailable while these updates require manual review: oxfmt, knip. Copy an AI prompt instead, or select only updates with the Update action.',
	);
	assert.match(
		dashboardCliBlockReason([selection({repository: 'missing-repo', localPath: null, cliEligible: true})]),
		/no working copy: missing-repo/,
	);
});

test('shared dashboard model exposes canonical labels, version summaries, and capabilities', () => {
	assert.equal(statusLabels.updates, 'Updates available');
	assert.equal(statusLabels.clean, 'Up to date');
	assert.equal(findingLabels.blocked, 'Waiting for compatibility');
	assert.equal(findingLabels.update, 'Update');
	const summary = versionSummaryParts(finding({id: '.:dependencies:alpha', package: 'alpha', status: 'update', target: '1.1.0'}));
	assert.equal(summary.primary, '<span class="version">1.0.0 → 1.1.0</span>');
	assert.equal(summary.secondary, '<span class="candidate">latest 2.0.0</span>');
	assert.deepEqual(
		{
			...staticLocalDashboardCapabilities,
		},
		{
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
		},
	);
	assert.equal(staticFleetDashboardCapabilities.filterRepositories, true);
});

test('renderFleetDashboard embeds a read-only shared console state and capability-gated shell', () => {
	const report: FleetReport = {
		version: 1,
		generatedAt: '2026-12-30T08:37:21.221Z',
		owner: 'fleet-owner',
		repositories: [
			repository({
				name: 'sample-repo',
				status: 'updates',
				localPath: '/work/sample-repo',
				localKind: 'discovered',
				localReady: true,
				checks: 'success',
				latestRelease: {
					tag: 'v1.2.3',
					url: 'https://github.example/release',
					publishedAt: '2026-02-15T00:00:00Z',
					commitsSince: 3,
					compareUrl: 'https://github.example/compare/v1.2.3...main',
				},
				totals: {projects: 1, outdated: 4, eligible: 1, review: 1, blocked: 0, deferred: 1, linked: 0, unsupported: 1, problems: 0},
				projects: [
					{
						path: '.',
						manager: 'npm',
						workspace: '.',
						lockfile: 'package-lock.json',
						verify: ['npm', 'run', 'verify'],
						verifySource: 'ci',
						verifyWarning: 'No "verify" script found; using the "ci" script.',
						status: 'supported',
					},
				],
				findings: [
					finding({id: '.:devDependencies:alpha', package: 'alpha', status: 'update', target: '1.1.0'}),
					finding({id: '.:devDependencies:<script>', package: '<script>alert(1)</script>', status: 'manual', target: '2.0.0'}),
					finding({id: '.:dependencies:late', package: 'late', status: 'deferred', reason: 'Wait for compatibility.'}),
					finding({id: '.:peerDependencies:peer', package: 'peer', status: 'unsupported', reason: 'Peer ranges need manual review.'}),
				],
			}),
			repository({
				name: 'broken-repo',
				status: 'error',
				reason: 'No npm or pnpm manager evidence.',
				totals: {projects: 0, outdated: 0, eligible: 0, review: 0, blocked: 0, deferred: 0, linked: 0, unsupported: 0, problems: 1},
				problems: [problem({project: 'test/fixtures/broken', code: 'unsupported-manager', message: 'No npm or pnpm manager evidence.'})],
			}),
		],
	};
	const html = renderFleetDashboard(report);
	const markup = staticMarkup(html);
	assert.match(html, /<title>Dependency maintenance dashboard<\/title>/);
	assert.match(markup, /class="fleet-details-owner">fleet-owner<\/span>/);
	assert.match(markup, /Generated 2026-12-30 08:37 UTC/);
	assert.match(markup, /Offline report/);
	assert.match(markup, /id="repo-search"/);
	assert.match(markup, /id="repo-status"/);
	assert.match(markup, /id="show-inactive"/);
	assert.match(markup, /id="select-all-updates"/);
	assert.match(markup, /id="select-whole-fleet"/);
	assert.match(markup, /id="copy-ai-prompt"/);
	assert.match(markup, /id="copy-cli-commands"[^>]*>.*?Copy CLI commands \(--apply: update, commit &amp; push\)<\/span><\/button>/);
	assert.match(markup, /id="select-cli-compatible"/);
	assert.match(markup, /id="column-picker"/);
	assert.match(markup, /id="repository-result-count"/);
	assert.match(markup, /id="repository-drawer"/);
	assert.match(markup, /id="drawer-body"/);
	assert.match(markup, /id="selection-details"/);
	assert.match(markup, /data-metric="updates"/);
	assert.match(markup, /--accent: #2563eb/);
	assert.doesNotMatch(markup, /id="refresh-changed"/);
	assert.doesNotMatch(markup, /id="update-all"/);
	assert.doesNotMatch(markup, /id="update-selected"/);
	assert.doesNotMatch(markup, /id="repo-git-status"/);
	assert.doesNotMatch(markup, /id="operation-progress"/);
	const payload = embeddedPayload(html);
	assert.equal(payload.capabilities.observeJobs, false);
	assert.equal(payload.capabilities.applyUpdates, false);
	assert.equal(payload.capabilities.copyPromptAndCommands, true);
	assert.equal(payload.capabilities.selectFindings, true);
	assert.equal(payload.capabilities.filterRepositories, true);
	assert.equal(payload.state.owner, 'fleet-owner');
	assert.equal(payload.state.generatedAt, '2026-12-30T08:37:21.221Z');
	assert.deepEqual(
		payload.state.repositories.map((entry) => entry.name),
		['sample-repo', 'broken-repo'],
	);
	const sample = payload.state.repositories[0];
	assert(sample);
	assert.equal(sample.report.findings.length, 4);
	assert.equal(sample.report.findings[1]?.package, '<script>alert(1)</script>');
	assert.equal(sample.report.projects[0]?.verifySource, 'ci');
	assert.equal(sample.localKind, 'discovered');
	assert.equal(payload.state.repositories[1]?.report.problems[0]?.message, 'No npm or pnpm manager evidence.');
	assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
	assert.match(html, /\\u003cscript\\u003ealert/);
	const script = clientScript(html);
	assert.doesNotThrow(() => new Script(script));
	assert.match(script, /const embedded = /);
	assert.match(script, /capabilities\.applyUpdates/);
	assert.match(script, /No repositories match the current filters/);
});

test('renderFleetDashboard handles an empty repository list', () => {
	const html = renderFleetDashboard({version: 1, generatedAt: '2026-12-30T08:37:21.221Z', owner: 'fleet-owner', repositories: []});
	const payload = embeddedPayload(html);
	assert.deepEqual(payload.state.repositories, []);
	assert.match(staticMarkup(html), /class="fleet-details-owner">fleet-owner<\/span>/);
	assert.match(staticMarkup(html), /Generated 2026-12-30 08:37 UTC/);
	assert.match(clientScript(html), /No repositories were found\./);
	assert.doesNotThrow(() => new Script(clientScript(html)));
});

test('renderFleetDashboard preserves multi-project repositories and managed working copies in embedded state', () => {
	const report: FleetReport = {
		version: 1,
		generatedAt: '2026-12-30T08:37:21.221Z',
		owner: 'fleet-owner',
		repositories: [
			repository({
				name: 'mono-repo',
				status: 'updates',
				localPath: '/work/fleet/.dependency-maintainer/workspaces/owner/mono-repo',
				localKind: 'managed',
				localReady: false,
				totals: {projects: 2, outdated: 2, eligible: 2, review: 0, blocked: 0, deferred: 0, linked: 0, unsupported: 0, problems: 0},
				projects: [
					{path: '.', manager: 'pnpm', workspace: '.', lockfile: 'pnpm-lock.yaml', verify: null, status: 'supported'},
					{path: 'apps/web', manager: 'pnpm', workspace: '.', lockfile: 'pnpm-lock.yaml', verify: null, status: 'supported'},
				],
				findings: [
					finding({id: '.:dependencies:root-package', package: 'root-package', status: 'update', target: '1.1.0'}),
					finding({
						id: 'apps/web:dependencies:web-package',
						package: 'web-package',
						project: 'apps/web',
						status: 'update',
						target: '1.1.0',
					}),
				],
			}),
		],
	};
	const html = renderFleetDashboard(report);
	const payload = embeddedPayload(html);
	const repo = payload.state.repositories[0];
	assert(repo);
	assert.equal(repo.localKind, 'managed');
	assert.equal(repo.localReady, false);
	assert.deepEqual(
		repo.report.projects.map((project) => project.path),
		['.', 'apps/web'],
	);
	assert.match(staticMarkup(html), /id="select-cli-compatible"/);
});

test('renderLocalDashboard uses the shared read-only console without repository filters', () => {
	const report: Report = {
		version: 1,
		projects: [{path: '.', manager: 'npm', workspace: '.', lockfile: 'package-lock.json', verify: ['npm', 'run', 'verify']}],
		findings: [
			finding({id: '.:devDependencies:alpha', package: 'alpha', status: 'update', target: '1.1.0'}),
			finding({id: '.:dependencies:late', package: 'late', status: 'deferred'}),
		],
		problems: [problem({project: '.', code: 'scan-lockfile', message: 'Refresh the lockfile.'})],
	};
	const html = renderLocalDashboard(report, '/work/sample-repo');
	const markup = staticMarkup(html);
	assert.match(html, /<title>Dependency maintenance report<\/title>/);
	assert.match(markup, /sample-repo · \/work\/sample-repo/);
	assert.match(markup, /id="copy-ai-prompt"/);
	assert.match(markup, /id="repository-drawer"/);
	assert.doesNotMatch(markup, /aria-label="Repository filters"/);
	assert.doesNotMatch(markup, /id="repo-search"/);
	assert.doesNotMatch(markup, /id="refresh-changed"/);
	const payload = embeddedPayload(html);
	assert.equal(payload.capabilities.filterRepositories, false);
	assert.equal(payload.capabilities.applyUpdates, false);
	const repo = payload.state.repositories[0];
	assert(repo);
	assert.equal(repo.name, 'sample-repo');
	assert.equal(repo.localPath, '/work/sample-repo');
	assert.equal(repo.report.findings.length, 2);
	assert.equal(repo.report.problems[0]?.message, 'Refresh the lockfile.');
	assert.doesNotThrow(() => new Script(clientScript(html)));
});

test('localDashboardRepository reports compatibility-blocked findings as up to date without offering an update', () => {
	const report: Report = {
		version: 1,
		projects: [{path: '.', manager: 'npm', workspace: '.', lockfile: 'package-lock.json', verify: ['npm', 'run', 'verify']}],
		findings: [
			finding({
				id: '.:devDependencies:typescript',
				package: 'typescript',
				status: 'blocked',
				target: '7.0.0',
				reason: 'Blocked by typedoc@0.28.0 requires typescript <7.',
				peerBlockers: [{package: 'typedoc', version: '0.28.0', range: '<7', source: 'installed'}],
			}),
		],
		problems: [],
	};
	const repositoryValue = localDashboardRepository(report, '/work/sample-repo');
	assert.equal(repositoryValue.status, 'clean');
	assert.equal(repositoryValue.totals.review, 0);
	assert.equal(repositoryValue.totals.blocked, 1);
	assert.equal(repositoryValue.totals.eligible, 0);
	const html = renderLocalDashboard(report, '/work/sample-repo');
	const payload = embeddedPayload(html);
	const repo = payload.state.repositories[0];
	assert(repo);
	assert.equal(repo.report.status, 'clean');
	assert.equal(repo.report.findings[0]?.status, 'blocked');
	assert.doesNotThrow(() => new Script(clientScript(html)));
});

test('repositoryStatus treats compatibility-blocked and deferred findings as up to date', () => {
	const blocked = finding({id: '.:devDependencies:typescript', package: 'typescript', status: 'blocked'});
	const manual = finding({id: '.:devDependencies:alpha', package: 'alpha', status: 'manual'});
	const update = finding({id: '.:devDependencies:beta', package: 'beta', status: 'update'});
	assert.equal(repositoryStatus(1, [blocked], 0), 'clean');
	assert.equal(repositoryStatus(1, [blocked, finding({id: '.:devDependencies:late', package: 'late', status: 'deferred'})], 0), 'clean');
	assert.equal(repositoryStatus(1, [blocked, manual], 0), 'review');
	assert.equal(repositoryStatus(1, [blocked, update], 0), 'updates');
	assert.equal(repositoryStatus(1, [finding({id: '.:dependencies:xlsx', package: 'xlsx', status: 'acknowledged'})], 0), 'clean');
});

test('renderFleetDashboard preserves repository metadata, warnings, and non-attention states in embedded state', () => {
	const report: FleetReport = {
		version: 1,
		generatedAt: '2026-12-30T08:37:21.221Z',
		owner: 'fleet-owner',
		repositories: [
			repository({
				name: 'clean-repo',
				status: 'clean',
				private: true,
				fork: true,
				archived: true,
				localPath: '/work/clean',
				checks: 'failure',
				deployment: {environment: 'production', state: 'success', createdAt: '2026-12-29T12:00:00Z'},
				warnings: ['Release lookup failed.', 'Deployment lookup failed.'],
				problems: [problem({project: '.', code: 'package-scan-failed', message: 'Warning only.'})],
			}),
		],
	};
	const payload = embeddedPayload(renderFleetDashboard(report));
	const repo = payload.state.repositories[0];
	assert(repo);
	assert.equal(repo.report.status, 'clean');
	assert.equal(repo.report.private, true);
	assert.equal(repo.report.fork, true);
	assert.equal(repo.report.archived, true);
	assert.equal(repo.report.checks, 'failure');
	assert.equal(repo.report.deployment?.environment, 'production');
	assert.deepEqual(repo.report.warnings, ['Release lookup failed.', 'Deployment lookup failed.']);
	assert.equal(repo.report.problems[0]?.message, 'Warning only.');
});

test('renderFleetDashboard preserves clean and unsupported projects individually in embedded state', () => {
	const report: FleetReport = {
		version: 1,
		generatedAt: '2026-12-30T08:37:21.221Z',
		owner: 'fleet-owner',
		repositories: [
			repository({
				name: 'examples',
				status: 'error',
				totals: {projects: 2, outdated: 0, eligible: 0, review: 0, blocked: 0, deferred: 0, linked: 0, unsupported: 0, problems: 1},
				projects: [
					{
						path: 'ollama',
						manager: 'pnpm',
						workspace: 'ollama',
						lockfile: 'pnpm-lock.yaml',
						verify: ['pnpm', 'run', 'verify'],
						status: 'supported',
					},
					{
						path: 'electron-test',
						manager: null,
						workspace: null,
						lockfile: null,
						verify: null,
						status: 'unsupported',
					},
				],
				problems: [problem({project: 'electron-test', code: 'unsupported-manager', message: 'No npm or pnpm manager evidence.'})],
			}),
		],
	};
	const payload = embeddedPayload(renderFleetDashboard(report));
	const repo = payload.state.repositories[0];
	assert(repo);
	assert.deepEqual(
		repo.report.projects.map((project) => ({path: project.path, status: project.status, lockfile: project.lockfile})),
		[
			{path: 'ollama', status: 'supported', lockfile: 'pnpm-lock.yaml'},
			{path: 'electron-test', status: 'unsupported', lockfile: null},
		],
	);
	assert.equal(repo.report.problems[0]?.message, 'No npm or pnpm manager evidence.');
	const script = clientScript(renderFleetDashboard(report));
	assert.match(script, /No outdated dependencies/);
	assert.match(script, /Not scanned: /);
});

test('renderFleetDashboard preserves multi-project findings and totals for shared client rendering', () => {
	const report: FleetReport = {
		version: 1,
		generatedAt: '2026-12-30T08:37:21.221Z',
		owner: 'fleet-owner',
		repositories: [
			repository({
				name: 'many-repo',
				status: 'review',
				totals: {projects: 1, outdated: 4, eligible: 2, review: 2, blocked: 0, deferred: 2, linked: 0, unsupported: 0, problems: 2},
				findings: [
					finding({id: 'a:devDependencies:alpha', package: 'alpha', status: 'update', target: '1.1.0'}),
					finding({id: 'a:devDependencies:beta', package: 'beta', status: 'update', target: '1.1.0'}),
					finding({id: 'a:devDependencies:one', package: 'one', status: 'manual'}),
					finding({id: 'a:devDependencies:two', package: 'two', status: 'manual'}),
					finding({id: 'a:devDependencies:late-one', package: 'late-one', status: 'deferred'}),
					finding({id: 'a:devDependencies:late-two', package: 'late-two', status: 'deferred'}),
					finding({id: 'packages/web:dependencies:gamma', package: 'gamma', status: 'unsupported', project: 'packages/web'}),
				],
				problems: [
					problem({project: '.', code: 'package-scan-failed', message: 'First problem.'}),
					problem({project: 'packages/web', code: 'package-scan-failed', message: 'Second problem.'}),
				],
			}),
		],
	};
	const payload = embeddedPayload(renderFleetDashboard(report));
	const repo = payload.state.repositories[0];
	assert(repo);
	assert.equal(repo.report.findings.length, 7);
	assert.equal(repo.report.problems.length, 2);
	assert.equal(repo.report.totals.eligible, 2);
	const html = renderFleetDashboard(report);
	assert.match(staticMarkup(html), /id="column-picker"/);
	assert.doesNotMatch(staticMarkup(html), /id="update-selected"/);
});

test('shared presentation helpers cover version, detail, line, and selection payload variants', () => {
	const updateFinding = finding({id: '.:dependencies:alpha', package: 'alpha', status: 'update', target: '1.1.0'});
	const sameLatest = finding({id: '.:dependencies:beta', package: 'beta', status: 'update', target: '2.0.0'});
	const manualFinding = finding({id: '.:dependencies:gamma', package: 'gamma', status: 'manual', target: '3.0.0'});
	const declaredOnly: Finding = {
		id: '.:dependencies:local',
		project: '.',
		section: 'dependencies',
		package: 'local',
		declared: 'file:../local',
		status: 'linked',
		reason: 'Linked package.',
	};
	assert.equal(versionSummaryParts(updateFinding).primary, '<span class="version">1.0.0 → 1.1.0</span>');
	assert.equal(versionSummaryParts(updateFinding).secondary, '<span class="candidate">latest 2.0.0</span>');
	assert.equal(versionSummaryParts(sameLatest).secondary, '');
	assert.equal(versionSummaryParts(manualFinding).secondary, '<span class="candidate">candidate 3.0.0</span>');
	assert.equal(versionSummaryParts(declaredOnly).primary, 'file:../local');
	assert.equal(versionSummaryParts(declaredOnly).secondary, '');
	const missingVersions = {...manualFinding, status: 'manual' as const, current: '1.0.0', latest: '2.0.0', target: '2.0.0'};
	assert.equal(versionSummaryParts(missingVersions).secondary, '');
	assert.deepEqual(findingDetailRows(updateFinding), [
		['Finding ID', '.:dependencies:alpha'],
		['Declared', '^1.0.0'],
		['Locked', '1.0.0'],
		['Latest', '2.0.0'],
		['Target', '1.1.0'],
	]);
	assert.deepEqual(findingDetailRows(manualFinding), [
		['Finding ID', '.:dependencies:gamma'],
		['Declared', '^1.0.0'],
		['Locked', '1.0.0'],
		['Latest', '2.0.0'],
		['Candidate', '3.0.0'],
	]);
	assert.deepEqual(findingDetailRows({...updateFinding, replacement: '^1.1.0'}).at(-1), ['Replacement', '^1.1.0']);
	assert.equal(isSelectableFinding(updateFinding), true);
	assert.equal(isSelectableFinding(manualFinding), true);
	assert.equal(isSelectableFinding(declaredOnly), false);
	assert.equal(
		findingLine(updateFinding),
		'- alpha (Dev): declared ^1.0.0, locked 1.0.0, latest 2.0.0, target 1.1.0. Update the declaration and lockfile.',
	);
	assert.equal(findingLine(declaredOnly), '- local (Prod): declared file:../local, locked unknown, latest unknown. Linked package.');
	const baseProject = {
		path: '.',
		manager: 'npm',
		workspace: '.',
		lockfile: 'package-lock.json',
		verify: ['npm', 'run', 'verify'],
		status: 'supported' as const,
	};
	assert.equal(projectLockfile(baseProject), 'package-lock.json');
	assert.equal(projectLockfile({...baseProject, workspace: null}), 'package-lock.json');
	assert.equal(projectLockfile({...baseProject, workspace: 'packages/web'}), 'packages/web/package-lock.json');
	assert.equal(projectLockfile({...baseProject, lockfile: null}), null);
	assert.deepEqual(verificationLines(baseProject), ["- 'npm' 'run' 'verify'"]);
	assert.deepEqual(verificationLines({...baseProject, verifyWarning: 'Using fallback.'}), [
		"- 'npm' 'run' 'verify'",
		'- Warning: Using fallback.',
	]);
	assert.deepEqual(verificationLines({...baseProject, verify: null}), [
		'- Run the project’s configured checks. Local dependency-maintainer updates require a verification command in dependency-maintainer.config.json.',
	]);
	assert.deepEqual(verificationLines(undefined), [
		'- Run the project’s configured checks. Local dependency-maintainer updates require a verification command in dependency-maintainer.config.json.',
	]);
	const localRepo = repository({name: 'local-repo', status: 'updates', url: '', localPath: null, defaultBranch: ''});
	const payload = selectionPayload(localRepo, undefined, {...updateFinding, status: 'update' as const}, 'line');
	assert.equal(payload.repository, 'local-repo');
	assert.equal(payload.localPath, null);
	assert.equal(payload.localReady, false);
	assert.equal(payload.branch, undefined);
	assert.equal(payload.cloneUrl, undefined);
	assert.equal(payload.lockfile, null);
	assert.equal(payload.cliEligible, false);
	assert.equal(payload.verification.length, 1);
	const hostedRepo = repository({
		name: 'hosted-repo',
		status: 'updates',
		url: 'https://github.example/owner/hosted-repo/',
		localPath: '/work/hosted-repo',
		localKind: 'managed',
		localReady: false,
		defaultBranch: 'main',
	});
	const manualPayload = selectionPayload(
		hostedRepo,
		{...baseProject, workspace: 'packages/web', lockfile: 'pnpm-lock.yaml'},
		{...manualFinding, status: 'manual' as const},
		'line',
	);
	assert.equal(manualPayload.cloneUrl, 'https://github.example/owner/hosted-repo.git');
	assert.equal(manualPayload.branch, 'main');
	assert.equal(manualPayload.localKind, 'managed');
	assert.equal(manualPayload.localReady, false);
	assert.equal(manualPayload.lockfile, 'packages/web/pnpm-lock.yaml');
	assert.equal(manualPayload.cliEligible, false);
	const repoWithClone = repository({
		name: 'clone-repo',
		status: 'updates',
		localPath: '/work/clone-repo',
		localKind: 'configured',
		cloneUrl: 'https://example.com/clone.git',
	});
	const clonePayload = selectionPayload(repoWithClone, baseProject, {...updateFinding, status: 'update' as const}, 'line');
	assert.equal(clonePayload.cloneUrl, 'https://example.com/clone.git');
	assert.equal(clonePayload.localReady, true);
	assert.equal(clonePayload.cliEligible, true);
});

test('dashboardTotals counts updates, review states, compatibility blockers, and errors', () => {
	const totals = dashboardTotals({
		repositories: [
			repository({
				name: 'alpha',
				status: 'updates',
				findings: [
					finding({id: 'a:u', package: 'u', status: 'update'}),
					finding({id: 'a:m', package: 'm', status: 'manual'}),
					finding({id: 'a:b', package: 'b', status: 'blocked'}),
				],
			}),
			repository({
				name: 'beta',
				status: 'error',
				findings: [finding({id: 'b:u', package: 'u2', status: 'update'}), finding({id: 'b:s', package: 's', status: 'unsupported'})],
			}),
		],
	});
	assert.deepEqual({...totals}, {updates: 2, review: 2, blocked: 1, errors: 1});
});
