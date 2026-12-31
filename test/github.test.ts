import {afterEach, expect, test, vi} from 'vitest';

import {listRepositories, repositoryMetadata} from '../src/github.js';

const API = {apiUrl: 'https://api.example.test', token: 'fixture', signal: new AbortController().signal};
const REPO = {...API, fullName: 'team/app', branch: 'release/v1', repositoryUrl: 'https://github.example/team/app'};

afterEach(() => {
	vi.restoreAllMocks();
});

test('another user is queried through the public repository endpoint with pagination', async () => {
	const repos = Array.from({length: 100}, (_, index) => ({
		name: `app-${index}`,
		full_name: `other/app-${index}`,
		private: false,
		archived: false,
		disabled: false,
		fork: false,
		default_branch: 'main',
		pushed_at: null,
		html_url: 'https://example.test',
		clone_url: 'https://example.test',
	}));
	const request = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValueOnce(Response.json({login: 'me'}))
		.mockResolvedValueOnce(Response.json({type: 'User'}))
		.mockResolvedValueOnce(Response.json(repos))
		.mockResolvedValueOnce(Response.json([]))
		.mockRejectedValue(new Error('unexpected request'));
	const result = await listRepositories({...API, owner: 'other'});
	expect(result.repositories).toHaveLength(100);
	expect(request.mock.calls.slice(2).map(([url]) => url)).toEqual([
		`${API.apiUrl}/users/other/repos?per_page=100&sort=full_name&page=1`,
		`${API.apiUrl}/users/other/repos?per_page=100&sort=full_name&page=2`,
	]);
});

test.each(['account', 'repositories'])('a missing %s response fails inventory instead of returning an empty list', async (missing) => {
	const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({login: 'me'}));
	if (missing === 'repositories') {
		request.mockResolvedValueOnce(Response.json({type: 'Organization'}));
	}
	request.mockResolvedValue(new Response(null, {status: 404}));
	await expect(listRepositories({...API, owner: 'team'})).rejects.toThrow('GitHub account not found: team');
});

test.each([
	{runs: [], expected: 'none'},
	{runs: [{status: 'in_progress', conclusion: null}], expected: 'pending'},
	{
		runs: [
			{status: 'queued', conclusion: null},
			{status: 'completed', conclusion: 'timed_out'},
		],
		expected: 'failure',
	},
])('checks are classified as $expected and the latest deployment status is resolved', async ({runs, expected}) => {
	const request = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValueOnce(new Response(null, {status: 404}))
		.mockResolvedValueOnce(Response.json([]))
		.mockResolvedValueOnce(Response.json({check_runs: runs}))
		.mockResolvedValueOnce(Response.json([{id: 42, environment: 'prod', created_at: 'yesterday'}]))
		.mockResolvedValueOnce(Response.json([{state: 'success', created_at: 'today'}]));
	const result = await repositoryMetadata(REPO);
	expect(result).toEqual({
		warnings: [],
		metadata: {latestRelease: null, checks: expected, deployment: {environment: 'prod', state: 'success', createdAt: 'today'}},
	});
	expect(request.mock.calls[2]?.[0]).toContain('/commits/release%2Fv1/check-runs');
	expect(request.mock.calls[4]?.[0]).toContain('/deployments/42/statuses');
});

test('API, schema and network errors remain distinct metadata warnings', async () => {
	vi.spyOn(globalThis, 'fetch')
		.mockResolvedValueOnce(new Response('access denied', {status: 403}))
		.mockResolvedValueOnce(Response.json({check_runs: 'invalid'}))
		.mockRejectedValueOnce(new Error('offline'));
	const result = await repositoryMetadata(REPO);
	expect(result.warnings).toHaveLength(3);
	expect(result.warnings[0]).toMatch(/403.*access denied/s);
	expect(result.warnings[1]).toContain('check_runs');
	expect(result.warnings[2]).toContain('offline');
	expect(result.metadata).toEqual({latestRelease: null, checks: 'none', deployment: null});
});

test('a failed deployment status request preserves the other metadata', async () => {
	vi.spyOn(globalThis, 'fetch')
		.mockResolvedValueOnce(Response.json({tag_name: 'v1', html_url: 'url', published_at: null}))
		.mockResolvedValueOnce(Response.json({check_runs: []}))
		.mockResolvedValueOnce(Response.json([{id: 9, environment: 'prod', created_at: 'today'}]))
		.mockResolvedValueOnce(new Response(null, {status: 503}))
		.mockResolvedValueOnce(Response.json({ahead_by: 2, html_url: 'https://github.example/compare'}));
	const {warnings, metadata} = await repositoryMetadata(REPO);
	expect(warnings[0]).toContain('503');
	expect(metadata.latestRelease?.tag).toBe('v1');
	expect(metadata.latestRelease?.commitsSince).toBe(2);
	expect(metadata.deployment).toBeNull();
});

test('repositories without a GitHub release fall back to the latest version tag and count commits since it', async () => {
	const request = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValueOnce(new Response(null, {status: 404}))
		.mockResolvedValueOnce(Response.json([{name: 'v1.2.0'}, {name: 'not-a-version'}, {name: 'v1.10.0'}]))
		.mockResolvedValueOnce(Response.json({check_runs: []}))
		.mockResolvedValueOnce(Response.json([]))
		.mockResolvedValueOnce(Response.json({ahead_by: 4, html_url: 'https://github.example/compare/v1.10.0'}));
	const {warnings, metadata} = await repositoryMetadata(REPO);
	expect(warnings).toEqual([]);
	expect(metadata.latestRelease).toEqual({
		tag: 'v1.10.0',
		url: 'https://github.example/team/app/releases/tag/v1.10.0',
		publishedAt: null,
		commitsSince: 4,
		compareUrl: 'https://github.example/compare/v1.10.0',
	});
	expect(request.mock.calls[4]?.[0]).toBe(`${API.apiUrl}/repos/team/app/compare/v1.10.0...release%2Fv1`);
});

test('repositories without a semantic version tag do not treat arbitrary tags as releases', async () => {
	const request = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValueOnce(new Response(null, {status: 404}))
		.mockResolvedValueOnce(
			Response.json([{name: 'static-airport-proximity-finder-git-f0bf9946d345f87b972f964ae86fa520b78e1a0a'}, {name: 'preview-deployment'}]),
		)
		.mockResolvedValueOnce(Response.json({check_runs: []}))
		.mockResolvedValueOnce(Response.json([]))
		.mockRejectedValue(new Error('unexpected request'));
	const {warnings, metadata} = await repositoryMetadata(REPO);
	expect(warnings).toEqual([]);
	expect(metadata.latestRelease).toBeNull();
	expect(request.mock.calls.map(([url]) => url)).toEqual([
		`${API.apiUrl}/repos/team/app/releases/latest`,
		`${API.apiUrl}/repos/team/app/tags?per_page=100`,
		`${API.apiUrl}/repos/team/app/commits/release%2Fv1/check-runs?per_page=100`,
		`${API.apiUrl}/repos/team/app/deployments?per_page=1`,
	]);
});

test('a failed comparison keeps the release without a commit count', async () => {
	vi.spyOn(globalThis, 'fetch')
		.mockResolvedValueOnce(Response.json({tag_name: 'v2', html_url: 'https://github.example/release', published_at: null}))
		.mockResolvedValueOnce(Response.json({check_runs: []}))
		.mockResolvedValueOnce(Response.json([]))
		.mockResolvedValueOnce(new Response(null, {status: 404}));
	const {warnings, metadata} = await repositoryMetadata(REPO);
	expect(warnings).toEqual([]);
	expect(metadata.latestRelease).toEqual({
		tag: 'v2',
		url: 'https://github.example/release',
		publishedAt: null,
		commitsSince: null,
		compareUrl: null,
	});
});
