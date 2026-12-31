import {strict as assert} from 'node:assert';

import {test} from 'vitest';

import {type FleetReport, type FleetRepository} from '../src/fleet.js';
import {renderFleetReport, renderFleetText} from '../src/html.js';
import {problem} from '../src/project.js';
import {type Finding} from '../src/scan.js';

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
		section: 'dependencies',
		declared: '^1.0.0',
		reason: 'Update the declaration and lockfile.',
		...overrides,
	};
}

function report(repositories: readonly FleetRepository[]): FleetReport {
	return {version: 1, generatedAt: '2026-12-30T08:37:21.221Z', owner: 'fleet-owner', repositories};
}

test('renderFleetReport includes repository metadata, findings, problems, and warnings', () => {
	const html = renderFleetReport(
		report([
			repository({
				name: 'alpha',
				status: 'updates',
				private: true,
				archived: true,
				fork: true,
				pushedAt: '2026-12-30T00:00:00Z',
				latestRelease: {
					tag: 'v1.2.3',
					url: 'https://github.example/fleet-owner/alpha/releases/v1.2.3',
					publishedAt: null,
					commitsSince: 3,
					compareUrl: 'https://github.example/fleet-owner/alpha/compare/v1.2.3...main',
				},
				checks: 'failure',
				deployment: {environment: 'production', state: 'success', createdAt: '2026-12-29T12:00:00Z'},
				totals: {projects: 1, outdated: 2, eligible: 1, review: 0, blocked: 0, deferred: 0, linked: 0, unsupported: 0, problems: 1},
				findings: [
					finding({id: '.:dependencies:a', package: 'a', status: 'update', current: '1.0.0', latest: '2.0.0', target: '2.0.0'}),
					finding({id: '.:dependencies:b', package: 'b', status: 'linked'}),
				],
				problems: [
					problem({project: 'app', code: 'package-scan-failed', message: 'Broken package.', suggestion: 'Fix the lockfile.'}),
					problem({project: '.', code: 'gitignored-project', severity: 'info', message: 'Discovery note.'}),
				],
				warnings: ['Metadata warning.'],
			}),
		]),
	);
	assert.match(html, /release <a href="https:\/\/github\.example\/fleet-owner\/alpha\/releases\/v1\.2\.3"/);
	assert.match(html, /production: success \(2026-12-29\)/);
	assert.match(html, /private<\/span>.*fork<\/span>.*archived<\/span>/);
	assert.match(html, /candidate 2\.0\.0/);
	assert.match(html, /Broken package\. Fix the lockfile\./);
	assert.match(html, /Discovery notes/);
	assert.match(html, /Metadata warnings/);
	assert.match(html, /CI failing/);
});

test('renderFleetReport handles repositories without attention or optional metadata', () => {
	const quiet = report([
		repository({name: 'quiet', status: 'clean', private: true}),
		repository({name: 'skipped', status: 'skipped', reason: 'Disabled.'}),
		repository({name: 'unsupported', status: 'unsupported', reason: 'No package manager.'}),
	]);
	const html = renderFleetReport(quiet);
	assert.match(html, /Nothing needs attention\./);
	assert.match(html, /pushed —/);
	assert.match(html, /Disabled\./);
	assert.doesNotMatch(html, /No package manager\.[^<]*<\/p>/);
	const text = renderFleetText(quiet);
	assert.match(text, /Needs attention:\n- Nothing needs attention\./);

	const failed = report([repository({name: 'failed', status: 'error', reason: 'Scan failed.'})]);
	assert.match(renderFleetReport(failed), /Scan failed\./);
	assert.match(renderFleetText(failed), /failed: Scan failed\./);
});

test('renderFleetText lists repositories without optional versions', () => {
	const text = renderFleetText(
		report([
			repository({
				name: 'alpha',
				status: 'updates',
				checks: 'failure',
				totals: {projects: 1, outdated: 2, eligible: 1, review: 0, blocked: 0, deferred: 0, linked: 0, unsupported: 0, problems: 0},
				findings: [finding({id: '.:dependencies:a', package: 'a', status: 'linked'})],
				problems: [problem({project: '.', code: 'gitignored-project', severity: 'info', message: 'Discovery note.'})],
			}),
		]),
	);
	assert.match(text, /Needs attention:\n- alpha: 2 outdated · 1 eligible · CI failing/);
	assert.match(text, /Linked a: \? → \?/);
	assert.match(text, /Discovery note\./);
});
