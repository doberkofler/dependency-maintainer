import {strict as assert} from 'node:assert';

import {test} from 'vitest';

import {type FleetReport, type FleetRepository} from '../src/fleet.js';
import {problem} from '../src/project.js';
import {formatElapsed, renderFleetSummary} from '../src/fleetSummary.js';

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

function report(repositories: readonly FleetRepository[]): FleetReport {
	return {version: 1, generatedAt: '2026-12-30T08:37:21.221Z', owner: 'fleet-owner', repositories};
}

test('formatElapsed renders seconds and minutes', () => {
	assert.equal(formatElapsed(-100), '0s');
	assert.equal(formatElapsed(59_999), '59s');
	assert.equal(formatElapsed(60_000), '1m 0s');
	assert.equal(formatElapsed(125_000), '2m 5s');
});

test('renderFleetSummary groups repeating causes and aligns totals', () => {
	const summary = renderFleetSummary(
		report([
			repository({
				name: 'alpha',
				status: 'error',
				reason: 'pkg-a: No matching locked version. Refresh the lockfile with your package manager first.',
				totals: {projects: 1, outdated: 2, eligible: 1, review: 0, blocked: 0, deferred: 0, linked: 0, unsupported: 0, problems: 1},
			}),
			repository({
				name: 'beta',
				status: 'error',
				reason: '@scope/pkg-b: No matching locked version. Refresh the lockfile with your package manager first.',
			}),
			repository({
				name: 'gamma',
				status: 'error',
				reason: 'Invalid pnpm-lock.yaml: Source contains multiple documents.\n\n---\n^',
			}),
			repository({
				name: 'delta',
				status: 'updates',
				totals: {projects: 1, outdated: 5, eligible: 3, review: 0, blocked: 0, deferred: 0, linked: 0, unsupported: 0, problems: 0},
			}),
			repository({name: 'epsilon', status: 'review'}),
			repository({name: 'zeta', status: 'skipped'}),
		]),
		{elapsedMilliseconds: 56_000, detailed: false},
	);
	assert.equal(
		summary,
		[
			'Scan incomplete after 56s',
			'',
			'Errors (3 repositories)',
			'  2  No matching locked version. Refresh the lockfile with your package manager first.',
			'  1  Invalid pnpm-lock.yaml: Source contains multiple documents. --- ^',
			'',
			'Summary',
			'  Total repositories     6',
			'  Updates available      1',
			'  Need review            1',
			'  Scan errors            3',
			'  Skipped                1',
			'  Outdated dependencies  7',
			'  Eligible updates       4',
		].join('\n'),
	);
});

test('renderFleetSummary reports compatibility-only repositories as up to date', () => {
	const summary = renderFleetSummary(
		report([
			repository({
				name: 'alpha',
				status: 'clean',
				totals: {projects: 1, outdated: 1, eligible: 0, review: 0, blocked: 1, deferred: 0, linked: 0, unsupported: 0, problems: 0},
			}),
		]),
		{
			elapsedMilliseconds: 1_000,
			detailed: false,
		},
	);
	assert.match(summary, /Up to date\s+1/);
	assert.doesNotMatch(summary, /Blocked/);
	assert.doesNotMatch(summary, /Need review/);
});

test('renderFleetSummary truncates long causes and completes without errors', () => {
	const longCause = `${'x'.repeat(150)}`;
	const incomplete = renderFleetSummary(report([repository({name: 'alpha', status: 'error', reason: longCause})]), {
		elapsedMilliseconds: 1_000,
		detailed: false,
	});
	assert.match(incomplete, /1  x{119}…/);

	const complete = renderFleetSummary(report([repository({name: 'clean', status: 'clean'})]), {
		elapsedMilliseconds: 1_000,
		detailed: false,
	});
	assert.equal(
		complete,
		[
			'Scan completed in 1s',
			'',
			'Summary',
			'  Total repositories     1',
			'  Up to date             1',
			'  Outdated dependencies  0',
			'  Eligible updates       0',
		].join('\n'),
	);
});

test('renderFleetSummary lists repository details when detailed', () => {
	const detailed = renderFleetSummary(
		report([
			repository({
				name: 'alpha',
				status: 'error',
				reason: 'pkg-a: No matching locked version.',
				problems: [
					problem({project: 'app', code: 'package-scan-failed', message: 'pkg-a: No matching locked version.\nRefresh the lockfile.'}),
					problem({project: '.', code: 'package-scan-failed', message: 'Second problem.'}),
				],
			}),
			repository({name: 'beta', status: 'error', reason: 'Fallback failure.'}),
		]),
		{elapsedMilliseconds: 2_000, detailed: true},
	);
	assert.match(
		detailed,
		/Errors \(2 repositories\)\n {2}alpha\n {4}app: pkg-a: No matching locked version\. Refresh the lockfile\.\n {4}Second problem\.\n {2}beta\n {4}Fallback failure\./,
	);
});
