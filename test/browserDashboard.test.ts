/// <reference lib="dom" />

import {strict as assert} from 'node:assert';
import {existsSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {createServer, type ServerResponse} from 'node:http';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

import {chromium, type Browser, type Page} from 'playwright-core';
import {test, type TestContext} from 'vitest';

import {renderFleetDashboard, renderLocalDashboard} from '../src/dashboard.js';
import {type DashboardJob, type DashboardJobFailure, type DashboardState} from '../src/dashboardTypes.js';
import {renderWebDashboard} from '../src/webDashboard.js';
import {type FleetReport, type FleetRepository, type FleetStatus} from '../src/fleet.js';
import {type Finding, type Report} from '../src/scan.js';
import {temporary} from './temporary.js';

function chromeExecutable(): string | undefined {
	const configured = process.env['CHROME_PATH'];
	const candidates = [
		configured,
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
		'/usr/bin/google-chrome',
		'/usr/bin/google-chrome-stable',
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
		'/opt/google/chrome/chrome',
	].filter((value): value is string => Boolean(value));
	return candidates.find((candidate) => existsSync(candidate));
}

const executablePath = chromeExecutable();

function updateFinding(pkg: string): Finding {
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
	};
}

function fleetRepository(name: string, findings: readonly Finding[], overrides: Partial<FleetRepository> = {}): FleetRepository {
	const status: FleetStatus = findings.some((finding) => finding.status === 'update')
		? 'updates'
		: findings.some((finding) => finding.status === 'manual')
			? 'review'
			: 'clean';
	return {
		name,
		url: `https://github.example/owner/${name}`,
		localPath: `/work/${name}`,
		localKind: 'discovered',
		localReady: true,
		private: false,
		archived: false,
		fork: false,
		defaultBranch: 'main',
		pushedAt: null,
		commit: null,
		latestRelease: null,
		checks: 'none',
		deployment: null,
		status,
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
				manager: 'npm',
				workspace: '.',
				lockfile: 'package-lock.json',
				verify: ['npm', 'run', 'verify'],
				status: 'supported',
			},
		],
		findings,
		problems: [],
		warnings: [],
		...overrides,
	};
}

function stateRepository(repository: FleetRepository): DashboardState['repositories'][number] {
	return {
		name: repository.name,
		url: repository.url,
		localPath: repository.localPath,
		localKind: repository.localKind ?? 'discovered',
		localReady: repository.localReady ?? true,
		private: repository.private,
		archived: repository.archived,
		fork: repository.fork,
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
		scannedAt: '2026-12-30T08:37:21.221Z',
		releasesCheckedAt: '2026-12-31T09:15:00.000Z',
		report: repository,
		deferRules: [],
		excludeRules: [],
		globalExcludeRules: [],
		configuration: null,
	};
}

async function withBrowser<T>(context: TestContext, action: (browser: Browser, page: Page) => Promise<T>): Promise<T> {
	assert(executablePath, 'Chrome is required for browser tests.');
	const browser = await chromium.launch({executablePath, headless: true, args: ['--no-sandbox']});
	context.onTestFinished(async () => {
		await browser.close();
	});
	const page = await browser.newPage({viewport: {width: 1280, height: 800}});
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
	return await action(browser, page);
}

async function writeReport(root: string, name: string, html: string): Promise<string> {
	const path = join(root, name);
	await writeFile(path, html, 'utf8');
	return pathToFileURL(path).href;
}

async function readClipboard(page: Page): Promise<string> {
	await page.waitForFunction(() => document.querySelector('#notice')?.textContent === 'Copied to clipboard.');
	return await page.evaluate(async () => await navigator.clipboard.readText());
}

type DensityLayout = {
	readonly headerHeight: number;
	readonly firstTop: number;
	readonly rowHeight: number;
	readonly visible: number;
	readonly pageOverflow: number;
	readonly tableOverflow: number;
};

async function densityLayout(page: Page): Promise<DensityLayout> {
	return await page.evaluate(() => {
		const rows = [...document.querySelectorAll<HTMLElement>('.repository-row')];
		const first = rows[0];
		if (!first) {
			throw new Error('No repository rows rendered.');
		}
		const table = first.closest('table');
		const container = table?.parentElement;
		if (!container) {
			throw new Error('Repository table container is missing.');
		}
		const header = document.querySelector<HTMLElement>('.topbar');
		return {
			headerHeight: header?.getBoundingClientRect().height ?? 0,
			firstTop: first.getBoundingClientRect().top,
			rowHeight: Math.max(...rows.map((row) => row.getBoundingClientRect().height)),
			visible: rows.filter((row) => row.getBoundingClientRect().bottom <= window.innerHeight).length,
			pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
			tableOverflow: container.scrollWidth - container.clientWidth,
		};
	});
}

test.skipIf(executablePath === undefined)(
	'static fleet report supports filters, compatible selection, clipboard, and focus',
	async (context) => {
		const root = await temporary(context);
		const report: FleetReport = {
			version: 1,
			generatedAt: '2026-12-30T08:37:21.221Z',
			owner: 'fleet-owner',
			repositories: [
				fleetRepository('alpha-repo', [updateFinding('pkg-a')]),
				fleetRepository('beta-repo', [updateFinding('pkg-b')], {
					localPath: null,
					localReady: false,
				}),
			],
		};
		const url = await writeReport(root, 'fleet.html', renderFleetDashboard(report));
		await withBrowser(context, async (_browser, page) => {
			const requests: string[] = [];
			page.on('request', (request) => requests.push(request.url()));
			await page.goto(url);
			await page.waitForSelector('.repository-row');
			assert.equal(await page.locator('.repository-row').count(), 2);
			assert.equal(await page.locator('#refresh-changed').count(), 0);
			assert.equal(await page.locator('#update-all').count(), 0);
			assert.match((await page.locator('.readonly-note').textContent()) ?? '', /Offline report · read-only/);

			await page.fill('#repo-search', 'beta');
			assert.equal(await page.locator('.repository-row').count(), 1);
			assert.equal(await page.locator('#selection-count').textContent(), '0 selected');
			await page.check('#select-all-updates');
			assert.equal(await page.locator('#selection-count').textContent(), '1 selected');
			await page.click('#select-whole-fleet');
			assert.match((await page.locator('#selection-count').textContent()) ?? '', /2 selected · 1 outside current view/);
			await page.click('#clear-filters');
			assert.equal(await page.locator('.repository-row').count(), 2);

			await page.uncheck('#select-all-updates');
			await page.check('#select-all-updates');
			assert.match((await page.locator('#selection-count').textContent()) ?? '', /2 selected/);
			assert.equal(await page.isDisabled('#copy-cli-commands'), true);
			await page.click('#select-cli-compatible');
			assert.equal(await page.locator('#selection-count').textContent(), '1 selected');
			assert.equal(await page.isDisabled('#copy-cli-commands'), false);
			await page.click('#copy-cli-commands');
			const copied = await readClipboard(page);
			assert.match(copied, /^# dependency-maintainer update --apply:/);
			assert.match(copied, /commits the verified changes/);
			assert.match(copied, /--apply$/m);
			assert.match(copied, /\/work\/alpha-repo/);
			assert.doesNotMatch(copied, /\/work\/beta-repo/);

			const trigger = page.locator('.repository-row[data-repository="alpha-repo"] .repo-open');
			await trigger.focus();
			await trigger.click();
			await page.waitForSelector('#repository-drawer:not([hidden])');
			assert.match((await page.locator('#drawer-body').textContent()) ?? '', /Effective configuration|Verification:/);
			assert.equal(await page.locator('#drawer-body [data-action="refresh"]').count(), 0);
			assert.equal(await page.locator('#drawer-body [data-action="update-repo"]').count(), 0);
			assert.equal(await page.locator('#drawer-body [data-action="changes"]').count(), 0);

			const repoUrl = 'https://github.example/owner/alpha-repo';
			const urlLink = page.locator('#drawer-body .repo-url a').first();
			assert.equal(await urlLink.getAttribute('href'), repoUrl);
			assert.equal(await urlLink.getAttribute('target'), '_blank');
			const urlCopy = page.locator('#drawer-body .repo-url .copy-control').first();
			assert.equal(await urlCopy.getAttribute('data-copy-value'), repoUrl);
			await urlCopy.click();
			await page.waitForFunction(async (expected) => (await navigator.clipboard.readText()) === expected, repoUrl);
			assert.equal(await urlCopy.evaluate((element) => element.classList.contains('copied')), true);
			assert.equal(await urlCopy.locator('.copy-check').isVisible(), true);
			await page.waitForFunction(
				() => !document.querySelector('#drawer-body .repo-url .copy-control')?.classList.contains('copied'),
				undefined,
				{timeout: 3500},
			);
			assert.equal(await urlCopy.evaluate((element) => element.classList.contains('copied')), false);

			await page.evaluate(() => {
				Object.defineProperty(navigator.clipboard, 'writeText', {
					configurable: true,
					value: () => Promise.reject(new Error('Clipboard denied.')),
				});
				document.execCommand = () => false;
			});
			const pathCopy = page.locator('#drawer-body .repo-path .copy-control').first();
			await pathCopy.click();
			await page.waitForSelector('#drawer-body .copy-feedback.copy-error');
			assert.match((await page.locator('#drawer-body .copy-feedback.copy-error').first().textContent()) ?? '', /Could not copy/);
			assert.equal(await pathCopy.evaluate((element) => element.classList.contains('copy-failed')), true);

			await page.locator('#drawer-close').focus();
			await page.keyboard.press('Escape');
			await page.waitForSelector('#repository-drawer', {state: 'hidden'});
			assert.equal(await trigger.evaluate((element) => element === document.activeElement), true);
			assert.deepEqual(
				requests.filter((request) => !request.startsWith('file:')),
				[],
			);
		});
	},
);

test.skipIf(executablePath === undefined)(
	'static local report renders the shared read-only interface without repository filters',
	async (context) => {
		const root = await temporary(context);
		const report: Report = {
			version: 1,
			projects: [{path: '.', manager: 'npm', workspace: '.', lockfile: 'package-lock.json', verify: ['npm', 'run', 'verify']}],
			findings: [updateFinding('local-package')],
			problems: [],
		};
		const url = await writeReport(root, 'local.html', renderLocalDashboard(report, '/work/local-repo'));
		await withBrowser(context, async (_browser, page) => {
			await page.goto(url);
			await page.waitForSelector('.repository-row');
			assert.equal(await page.locator('.repository-row').count(), 1);
			assert.equal(await page.locator('#repo-search').count(), 0);
			assert.equal(await page.locator('#repo-status').count(), 0);
			assert.equal(await page.locator('#refresh-changed').count(), 0);
			assert.equal(await page.locator('#update-all').count(), 0);
			await page.check('#select-all-updates');
			assert.equal(await page.isDisabled('#copy-cli-commands'), false);
			await page.click('#copy-cli-commands');
			const copied = await readClipboard(page);
			assert.match(copied, /^# dependency-maintainer update --apply:/);
			assert.match(copied, /commits the verified changes/);
			assert.match(copied, /\/work\/local-repo/);
		});
	},
);

test.skipIf(executablePath === undefined)(
	'dashboard keeps header compact, rows single-line, and table overflow contained',
	async (context) => {
		const root = await temporary(context);
		const repositories = Array.from({length: 35}, (_, index) =>
			fleetRepository(`repo-${String(index).padStart(2, '0')}-sample`, [], {private: index % 7 === 0}),
		);
		const url = await writeReport(
			root,
			'density.html',
			renderFleetDashboard({
				version: 1,
				generatedAt: '2026-12-30T08:37:21.221Z',
				owner: 'fleet-owner',
				repositories,
			}),
		);
		await withBrowser(context, async (_browser, page) => {
			await page.goto(url);
			await page.waitForSelector('.repository-row');
			assert.equal(await page.locator('.repository-row').count(), 35);

			await page.setViewportSize({width: 1460, height: 800});
			const wide = await densityLayout(page);
			assert.ok(wide.headerHeight <= 64, `header is ${String(wide.headerHeight)} px high`);
			assert.ok(wide.firstTop <= 300, `first repository starts at ${String(wide.firstTop)} px`);
			assert.ok(wide.rowHeight <= 36, `row is ${String(wide.rowHeight)} px high`);
			assert.ok(wide.visible >= 16, `only ${String(wide.visible)} repositories are fully visible`);
			assert.equal(wide.pageOverflow, 0);
			assert.equal(wide.tableOverflow, 0);

			await page.setViewportSize({width: 1280, height: 800});
			const medium = await densityLayout(page);
			assert.ok(medium.headerHeight <= 64, `header is ${String(medium.headerHeight)} px high at 1280`);
			assert.ok(medium.rowHeight <= 36, `row is ${String(medium.rowHeight)} px high at 1280`);
			assert.ok(medium.visible >= 15, `only ${String(medium.visible)} repositories are visible at 1280`);
			assert.equal(medium.pageOverflow, 0);
			assert.equal(medium.tableOverflow, 0);

			await page.setViewportSize({width: 1024, height: 800});
			await page.waitForFunction(() => document.querySelector('.repo-table-scroll')?.classList.contains('scrollable'));
			const narrow = await densityLayout(page);
			assert.ok(narrow.rowHeight <= 36, `row is ${String(narrow.rowHeight)} px high at 1024`);
			assert.equal(narrow.pageOverflow, 0);
			assert.ok(narrow.tableOverflow > 0, 'narrow table should scroll inside its own container');
		});
	},
);

test.skipIf(executablePath === undefined)(
	'live dashboard keeps drawer focus across snapshots and confirms update side effects',
	async (context) => {
		const root = await temporary(context);
		const alpha = fleetRepository('alpha-repo', [updateFinding('pkg-a')]);
		const beta = fleetRepository('beta-repo', [updateFinding('pkg-b')]);
		let currentState: DashboardState = {
			version: 1,
			root,
			owner: 'live-owner',
			generatedAt: '2026-12-30T08:37:21.221Z',
			repositories: [stateRepository(alpha), stateRepository(beta)],
			jobs: [],
		};
		const clients = new Set<ServerResponse>();
		const server = createServer((request, response) => {
			const url = new URL(request.url ?? '/', 'http://127.0.0.1');
			if (url.pathname === '/') {
				response.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
				response.end(renderWebDashboard('browser-test-token'));
				return;
			}
			if (url.pathname === '/api/state') {
				response.writeHead(200, {'content-type': 'application/json'});
				response.end(JSON.stringify(currentState));
				return;
			}
			if (url.pathname === '/api/events') {
				response.writeHead(200, {
					'content-type': 'text/event-stream',
					'cache-control': 'no-cache',
					connection: 'keep-alive',
				});
				response.write(`event: snapshot\ndata: ${JSON.stringify(currentState)}\n\n`);
				clients.add(response);
				request.on('close', () => {
					clients.delete(response);
				});
				return;
			}
			if (url.pathname === '/emit' && request.method === 'POST') {
				let body = '';
				request.on('data', (chunk: Buffer) => {
					body += chunk.toString();
				});
				request.on('end', () => {
					const parsed: unknown = JSON.parse(body);
					currentState = parsed as DashboardState;
					for (const client of clients) {
						client.write(`event: snapshot\ndata: ${JSON.stringify(currentState)}\n\n`);
					}
					response.writeHead(204);
					response.end();
				});
				return;
			}
			response.writeHead(404);
			response.end();
		});
		await new Promise<void>((resolve) => {
			server.listen(0, '127.0.0.1', resolve);
		});
		context.onTestFinished(async () => {
			for (const client of clients) {
				client.destroy();
			}
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
			});
		});
		const address = server.address();
		assert(address && typeof address === 'object');
		const baseUrl = `http://127.0.0.1:${String(address.port)}`;
		await withBrowser(context, async (_browser, page) => {
			await page.goto(baseUrl);
			await page.waitForSelector('.repository-row');
			await page.waitForFunction(() => document.querySelector('#connection')?.textContent === 'Live connection active');
			assert.equal(await page.locator('#refresh-changed').count(), 1);
			assert.equal(await page.locator('#refresh-all').count(), 1);
			assert.equal(await page.locator('#refresh-toggle').count(), 0);
			assert.equal(await page.locator('#refresh-menu').count(), 0);
			assert.equal(await page.locator('#update-all').count(), 1);
			const liveHeaderHeight = await page.locator('.topbar').evaluate((element) => element.getBoundingClientRect().height);
			assert.ok(liveHeaderHeight <= 64, `live header is ${String(liveHeaderHeight)} px high`);
			await page.click('.fleet-details-summary');
			await page.waitForSelector('.fleet-details-panel');
			const detailsText = await page.locator('.fleet-details-panel').innerText();
			assert.match(detailsText, /Scan root/);
			assert.match(detailsText, /All scans complete/);
			await page.click('.fleet-details-summary');

			await page.fill('#repo-search', 'beta');
			assert.equal(await page.locator('.repository-row').count(), 1);
			await page.check('#select-all-updates');
			assert.equal(await page.locator('#selection-count').textContent(), '1 selected · 1 ready to update');
			assert.equal(await page.locator('#update-all').textContent(), 'Update visible (1)');
			await page.click('#select-whole-fleet');
			assert.match((await page.locator('#selection-count').textContent()) ?? '', /2 selected · 1 outside current view/);
			await page.click('#clear-filters');
			await page.uncheck('#select-all-updates');

			const trigger = page.locator('.repository-row[data-repository="alpha-repo"] .repo-open');
			await trigger.focus();
			await trigger.click();
			await page.waitForSelector('#repository-drawer:not([hidden])');
			const drawerCheckbox = page.locator('#drawer-body .update-select').first();
			await drawerCheckbox.focus();
			const findingId = await drawerCheckbox.getAttribute('data-id');
			assert(findingId);
			const updated = fleetRepository('alpha-repo', [{...updateFinding('pkg-a'), reason: 'Updated reason from a live snapshot.'}]);
			await fetch(`${baseUrl}/emit`, {
				method: 'POST',
				body: JSON.stringify({...currentState, repositories: [stateRepository(updated), stateRepository(beta)]}),
			});
			await page.waitForFunction(() => document.querySelector('#drawer-body .reason')?.textContent?.includes('Updated reason'));
			assert.equal(await page.locator('#repository-drawer').isVisible(), true);
			const activeFinding = await page.evaluate(() => {
				const active = document.activeElement;
				return active instanceof HTMLElement ? active.dataset['id'] : undefined;
			});
			assert.equal(activeFinding, findingId);
			assert.equal(await drawerCheckbox.isChecked(), false);

			await drawerCheckbox.check();
			await page.click('#drawer-close');
			await page.waitForSelector('#repository-drawer', {state: 'hidden'});
			await page.click('#update-selected');
			await page.waitForSelector('#modal:not([hidden])');
			assert.equal(await page.locator('#modal-title').textContent(), 'Confirm dependency updates');
			const modalText = (await page.locator('#modal-body').textContent()) ?? '';
			assert.match(modalText, /committed as chore\(deps\): update dependencies and pushed/);
			assert.match(modalText, /branch main/);
			assert.match(modalText, /push fails after a verified commit, that commit remains local for retry/);
			await page.click('#modal-cancel');
			await page.waitForSelector('#modal', {state: 'hidden'});

			const failure: DashboardJobFailure = {
				repository: 'alpha-repo',
				message: 'pnpm run verify exited with 1.\nVerification rejected: GITHUB_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwxyz',
				stage: 'verification',
				failedCommand: 'pnpm run verify',
				exitCode: 1,
				output: 'Error: verification rejected',
				outputTruncated: false,
				logs: ['alpha-repo: $ pnpm run verify', 'alpha-repo: Authorization: Bearer abcdef1234567890'],
				logsTruncated: true,
				selections: [
					{
						id: '.:dependencies:pkg-a',
						project: '.',
						section: 'dependencies',
						package: 'pkg-a',
						declared: '^1.0.0',
						current: '1.0.0',
						target: '1.1.0',
						replacement: '^1.1.0',
					},
				],
				workingCopy: {
					path: '/work/alpha-repo',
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
					diff: 'diff --git a/package.json b/package.json\n-pkg-a ^1.0.0\n+pkg-a ^1.1.0',
					diffTruncated: false,
				},
				environment: {platform: 'darwin', nodeVersion: 'v26.0.0', packageManager: 'npm'},
			};
			const failureJob: DashboardJob = {
				id: 'job-failed-browser',
				kind: 'update',
				label: 'Update pkg-a in alpha-repo',
				status: 'failed',
				repositoryNames: ['alpha-repo'],
				findingIds: ['.:dependencies:pkg-a'],
				createdAt: '2026-12-30T08:00:00.000Z',
				startedAt: '2026-12-30T08:00:01.000Z',
				finishedAt: '2026-12-30T08:00:03.000Z',
				progress: {completed: 1, total: 1, current: null, active: []},
				message: 'Updated 0 dependencies; 1 repository(ies) failed.',
				logs: [...failure.logs],
				logsTruncated: true,
				failures: [failure],
				result: {updated: 0, changedFiles: [], failures: [failure]},
				refresh: null,
			};
			currentState = {...currentState, jobs: [failureJob]};
			await fetch(`${baseUrl}/emit`, {
				method: 'POST',
				body: JSON.stringify(currentState),
			});
			await page.waitForTimeout(100);
			const triggerAgain = page.locator('.repository-row[data-repository="alpha-repo"] .repo-open');
			await triggerAgain.click();
			await page.waitForSelector('#repository-drawer:not([hidden])');
			await page.waitForSelector('#drawer-body [data-action="diagnose-failure"]');
			await page.click('#drawer-body [data-action="diagnose-failure"]');
			await page.waitForSelector('#modal:not([hidden])');
			assert.equal(await page.locator('#modal-title').textContent(), 'Failure diagnostic prompt · alpha-repo');
			const preview = await page.locator('#diagnostic-prompt-preview').inputValue();
			assert.match(preview, /## Failed operation/);
			assert.match(preview, /Failure stage: Verification/);
			assert.match(preview, /Command: pnpm run verify/);
			assert.match(preview, /Exit code: 1/);
			assert.match(preview, /pkg-a/);
			assert.match(preview, /## Recovery/);
			assert.match(preview, /\[REDACTED/);
			assert.doesNotMatch(preview, /ghp_1234567890abcdefghijklmnopqrstuvwxyz|abcdef1234567890/);
			await page.click('#modal-confirm');
			await page.waitForFunction(async (expected) => (await navigator.clipboard.readText()) === expected, preview);
		});
	},
);
