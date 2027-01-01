import {strict as assert} from 'node:assert';
import {Script} from 'node:vm';

import {test} from 'vitest';

import {
	dashboardCliBlockReason,
	dashboardCommands,
	dashboardPrompt,
	renderFleetDashboard,
	renderLocalDashboard,
	type DashboardSelection,
} from '../src/dashboard.js';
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
			"dependency-maintainer update --root '/work/bob'\\''s repo' '.:devDependencies:alpha' '.:devDependencies:gamma' --apply",
			"dependency-maintainer update --root '/work/other' '.:dependencies:beta' --apply",
		].join('\n'),
	);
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

test('renderFleetDashboard summarises dependency states and renders interactive controls', () => {
	const report: FleetReport = {
		version: 1,
		generatedAt: '2026-12-30T08:37:21.221Z',
		owner: 'fleet-owner',
		repositories: [
			repository({
				name: 'sample-repo',
				status: 'updates',
				localPath: '/work/sample-repo',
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
	assert.match(html, /<title>Dependency maintenance dashboard<\/title>/);
	assert.match(html, /fleet-owner · generated 2026-12-30 08:37 UTC/);
	assert.match(html, /Compatible updates<\/span><strong class="metric-count">1<\/strong>/);
	assert.match(html, /Manual review<\/span><strong class="metric-count">2<\/strong>/);
	assert.match(html, /Scan errors<\/span><strong class="metric-count">1<\/strong>/);
	assert.doesNotMatch(html, /Postponed<\/span>/);
	assert.match(html, /1 deferred/);
	assert.match(html, /id="select-all-updates"/);
	assert.match(html, /id="only-problems" checked/);
	assert.match(html, /id="repo-search"/);
	assert.match(html, /id="copy-ai-prompt"[^>]*data-label="Copy AI prompt" disabled/);
	assert.match(html, /id="copy-cli-commands"[^>]*data-label="Copy CLI commands" disabled/);
	assert.match(html, /class="update-select"/);
	assert.equal([...html.matchAll(/class="update-select"/g)].length, 2);
	assert.match(html, /id="repo-sample-repo" class="repository" data-attention="true"/);
	assert.match(html, /id="repo-broken-repo" class="repository" data-attention="true"/);
	assert.match(html, /Local path: <code>\/work\/sample-repo<\/code>/);
	assert.match(html, /Verification: npm run verify/);
	assert.match(html, /No &quot;verify&quot; script found; using the &quot;ci&quot; script\./);
	assert.match(html, /class="repository-select"/);
	assert.doesNotMatch(html, /class="project-select"/);
	assert.match(html, /data-copy-repository="sample-repo" data-copy-kind="ai"/);
	assert.match(html, /data-copy-repository="sample-repo" data-copy-kind="cli"/);
	assert.doesNotMatch(html, /<h4>Root project<\/h4>/);
	assert.match(html, /<div class="project-meta">/);
	assert.match(html, /npm · workspace root \. · package-lock\.json/);
	assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
	assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
	assert.match(html, /Scan problems \(1\)<\/h4>/);
	assert.match(html, /test\/fixtures\/broken/);
	assert.match(html, /No npm or pnpm manager evidence\./);
	assert.match(html, /Repository metadata/);
	assert.match(html, /Wait for compatibility\./);
	assert.match(html, /Peer ranges need manual review\./);
	assert.match(html, /dashboardPrompt = function dashboardPrompt|dashboardPrompt = dashboardPrompt/);
	assert.match(html, /navigator\.clipboard\.writeText/);
	assert.match(html, /repository\.hidden = !attention \|\| !matches/);
	assert.match(html, /const visible = visibleSelects\(\);/);
	assert.match(html, /selectAll\.checked = visible\.length > 0 && activeVisible\.length === visible\.length/);
	assert.match(html, /for \(const input of visibleSelects\(\)\)/);
	assert.match(html, /input\.checked = false;/);
	assert.match(html, /onlyProblems\?\.addEventListener\('change', onFilterChange\)/);
	const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
	assert(script);
	assert.doesNotThrow(() => new Script(script));
	const payloads = [...html.matchAll(/data-payload="([^"]*)"/g)].map((match) => match[1] ?? '');
	assert.equal(payloads.length, 2);
	const first = JSON.parse(
		(payloads[0] ?? '')
			.replaceAll('&quot;', '"')
			.replaceAll('&#39;', "'")
			.replaceAll('&lt;', '<')
			.replaceAll('&gt;', '>')
			.replaceAll('&amp;', '&'),
	) as DashboardSelection;
	assert.equal(first.localPath, '/work/sample-repo');
	assert.equal(first.lockfile, 'package-lock.json');
	assert.deepEqual(first.verification, ["- 'npm' 'run' 'verify'", '- Warning: No "verify" script found; using the "ci" script.']);
	assert.equal(first.cliEligible, true);
});

test('renderFleetDashboard handles an empty repository list', () => {
	const html = renderFleetDashboard({version: 1, generatedAt: '2026-12-30T08:37:21.221Z', owner: 'fleet-owner', repositories: []});
	assert.match(html, /No repositories were found\./);
	assert.match(html, /Compatible updates<\/span><strong class="metric-count">0<\/strong>/);
});

test('renderFleetDashboard shows project headings only for multi-project repositories and labels managed working copies', () => {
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
	assert.doesNotMatch(html, /class="project-select"/);
	assert.doesNotMatch(html, /Select project updates/);
	assert.match(html, /<h4>Root project<\/h4>/);
	assert.match(html, /<h4>apps\/web<\/h4>/);
	assert.match(html, /Managed working copy \(created on first update\)/);
	assert.match(html, /id="select-cli-compatible"/);
});

test('renderLocalDashboard reuses selection controls for a single checkout', () => {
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
	assert.match(html, /<title>Dependency maintenance report<\/title>/);
	assert.match(html, /<code>\/work\/sample-repo<\/code>/);
	assert.match(html, /Compatible updates<\/span><strong class="metric-count">1<\/strong>/);
	assert.match(html, /Scan problems<\/span><strong class="metric-count">1<\/strong>/);
	assert.match(html, /<details open>/);
	assert.doesNotMatch(html, /View on GitHub/);
	assert.doesNotMatch(html, /Repository metadata/);
	assert.match(html, /Local path: <code>\/work\/sample-repo<\/code>/);
	assert.match(html, /Refresh the lockfile\./);
	assert.match(html, /<span class="version">1\.0\.0 → 1\.1\.0<\/span><span class="candidate">latest 2\.0\.0<\/span>/);
	assert.match(html, /&quot;cliEligible&quot;:true/);
	assert.match(html, /data-attention="true"/);
	const parser = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
	assert(parser);
	assert.doesNotThrow(() => new Script(parser));
});

test('renderLocalDashboard reports compatibility-blocked findings as up to date without offering an update', () => {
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
	const html = renderLocalDashboard(report, '/work/sample-repo');
	assert.match(html, /Manual review<\/span><strong class="metric-count">0<\/strong>/);
	assert.match(html, /Waiting for compatibility<\/span><strong class="metric-count">1<\/strong>/);
	assert.match(html, /<span class="status status-clean">Up to date<\/span>/);
	assert.doesNotMatch(html, /<span class="status status-review">/);
	assert.doesNotMatch(html, /Postpone/);
	assert.match(html, /action-blocked">Waiting for compatibility</);
	assert.match(html, /Blocked by typedoc@0\.28\.0 requires typescript &lt;7\./);
	assert.doesNotMatch(html, /class="update-select"/);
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

test('renderFleetDashboard renders repository metadata, warnings, and non-attention states', () => {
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
	const html = renderFleetDashboard(report);
	assert.match(html, /data-attention="true"/);
	assert.match(html, /main · pushed — · CI failure · private · archived · fork/);
	assert.match(html, /production: success \(2026-12-29\)/);
	assert.match(html, /Metadata warnings \(2\)/);
	assert.match(html, /Release lookup failed\./);
	assert.match(html, /Warning only\./);
	assert.match(html, /1 problem/);
});

test('renderFleetDashboard lists clean and unsupported projects individually', () => {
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
	const html = renderFleetDashboard(report);
	assert.match(html, /data-search="[^"]*electron-test/);
	assert.match(html, /<h4>ollama<\/h4>/);
	assert.match(html, /No outdated dependencies\./);
	assert.match(html, /<h4>electron-test<\/h4>/);
	assert.match(html, /Not scanned: No npm or pnpm manager evidence\./);
	assert.match(html, /no manager · not scanned/);
	assert.doesNotMatch(html, /Verification: not configured/);
});

test('renderFleetDashboard pluralises repository counts and renders fallback project metadata', () => {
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
	const html = renderFleetDashboard(report);
	assert.match(html, /2 updates · 3 reviews · 2 deferred · 2 problems/);
	assert.match(html, /unknown · no lockfile/);
	assert.match(html, /<h4>packages\/web<\/h4>/);
});
