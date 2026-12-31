import {compare as compareVersions, valid} from 'semver';
import {z} from 'zod';

import {errorMessage} from './config.js';

export type Repository = {
	readonly name: string;
	readonly fullName: string;
	readonly private: boolean;
	readonly archived: boolean;
	readonly disabled: boolean;
	readonly fork: boolean;
	readonly defaultBranch: string;
	readonly pushedAt: string | null;
	readonly url: string;
	readonly cloneUrl: string;
};

export type RepositoryRelease = {
	readonly tag: string;
	readonly url: string;
	readonly publishedAt: string | null;
	readonly commitsSince: number | null;
	readonly compareUrl: string | null;
};

export type RepositoryMetadata = {
	readonly latestRelease: RepositoryRelease | null;
	readonly checks: 'success' | 'failure' | 'pending' | 'none';
	readonly deployment: {readonly environment: string; readonly state: string; readonly createdAt: string} | null;
};

export type MetadataResult = {readonly metadata: RepositoryMetadata; readonly warnings: readonly string[]};

const accountSchema = z.object({type: z.enum(['User', 'Organization'])});
const viewerSchema = z.object({login: z.string().min(1)});
const repositorySchema = z.object({
	name: z.string(),
	full_name: z.string(),
	private: z.boolean(),
	archived: z.boolean(),
	disabled: z.boolean(),
	fork: z.boolean(),
	default_branch: z.string(),
	pushed_at: z.string().nullable(),
	html_url: z.string(),
	clone_url: z.string(),
});
const repositoryListSchema = z.array(repositorySchema);
const releaseSchema = z.object({tag_name: z.string(), html_url: z.string(), published_at: z.string().nullable()});
const tagsSchema = z.array(z.object({name: z.string()}));
const compareSchema = z.object({ahead_by: z.number().int().nonnegative(), html_url: z.string()});
const checkRunSchema = z.object({status: z.string(), conclusion: z.string().nullable()});
const checksSchema = z.object({check_runs: z.array(checkRunSchema)});
const deploymentSchema = z.object({id: z.number(), environment: z.string(), created_at: z.string()});
const deploymentListSchema = z.array(deploymentSchema);
const deploymentStatusSchema = z.object({state: z.string(), created_at: z.string()});
const deploymentStatusListSchema = z.array(deploymentStatusSchema);

type ApiOptions = {readonly apiUrl: string; readonly token: string; readonly signal: AbortSignal};
type Attempt<T> = {readonly value: T | null; readonly warning: string | null};

async function request(options: ApiOptions, path: string): Promise<unknown> {
	const signal = AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]);
	const response = await fetch(`${options.apiUrl}${path}`, {
		headers: {
			accept: 'application/vnd.github+json',
			authorization: `Bearer ${options.token}`,
			'x-github-api-version': '2022-11-28',
		},
		signal,
	});
	if (response.status === 404) {
		return null;
	}
	if (!response.ok) {
		const detail = (await response.text()).trim();
		throw new Error(`GitHub request failed: ${response.status} ${path}${detail ? `\n${detail.slice(-400)}` : ''}`);
	}
	const body: unknown = JSON.parse(await response.text());
	return body;
}

async function attempt<T>(options: ApiOptions, path: string, schema: z.ZodType<T>): Promise<Attempt<T>> {
	try {
		const body = await request(options, path);
		return {value: body === null ? null : schema.parse(body), warning: null};
	} catch (error) {
		return {value: null, warning: `${path}: ${errorMessage(error)}`};
	}
}

function classifyChecks(runs: readonly z.output<typeof checkRunSchema>[]): RepositoryMetadata['checks'] {
	if (runs.length === 0) {
		return 'none';
	}
	const failing = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure']);
	if (runs.some((run) => run.conclusion !== null && failing.has(run.conclusion))) {
		return 'failure';
	}
	if (runs.some((run) => run.status !== 'completed')) {
		return 'pending';
	}
	return 'success';
}

/**
 * Lists every repository the account owns, including private repositories.
 *
 * Private repositories of the authenticated account are only returned by the
 * `/user/repos` endpoint, not by `/users/{owner}/repos`. The token determines
 * visibility, so callers require one instead of risking a silent gap.
 */
export async function listRepositories(
	options: ApiOptions & {readonly owner: string | undefined},
): Promise<{readonly owner: string; readonly repositories: readonly Repository[]}> {
	const viewer = viewerSchema.parse(await request(options, '/user'));
	const owner = options.owner ?? viewer.login;
	let base: string;
	if (owner.toLowerCase() === viewer.login.toLowerCase()) {
		base = '/user/repos?type=owner';
	} else {
		const login = encodeURIComponent(owner);
		const account = await request(options, `/users/${login}`);
		if (account === null) {
			throw new Error(`GitHub account not found: ${owner}`);
		}
		base = accountSchema.parse(account).type === 'Organization' ? `/orgs/${login}/repos` : `/users/${login}/repos`;
	}
	const repositories: Repository[] = [];
	const separator = base.includes('?') ? '&' : '?';
	for (let page = 1; ; page++) {
		const body = await request(options, `${base}${separator}per_page=100&sort=full_name&page=${page}`);
		if (body === null) {
			throw new Error(`GitHub account not found: ${owner}`);
		}
		const batch = repositoryListSchema.parse(body);
		repositories.push(
			...batch.map((item) => ({
				name: item.name,
				fullName: item.full_name,
				private: item.private,
				archived: item.archived,
				disabled: item.disabled,
				fork: item.fork,
				defaultBranch: item.default_branch,
				pushedAt: item.pushed_at,
				url: item.html_url,
				cloneUrl: item.clone_url,
			})),
		);
		if (batch.length < 100) {
			return {owner, repositories};
		}
	}
}

type Tag = z.output<typeof tagsSchema>[number];

function latestVersionTag(tags: readonly Tag[]): string | null {
	let latest: {readonly name: string; readonly version: string} | null = null;
	for (const tag of tags) {
		const version = valid(tag.name);
		if (version === null) {
			continue;
		}
		if (latest === null || compareVersions(version, latest.version) > 0) {
			latest = {name: tag.name, version};
		}
	}
	return latest?.name ?? tags[0]?.name ?? null;
}

/** Reads release, check, and deployment state. Failures become warnings, never hard errors. */
export async function repositoryMetadata(
	options: ApiOptions & {readonly fullName: string; readonly branch: string; readonly repositoryUrl: string},
): Promise<MetadataResult> {
	const warnings: string[] = [];
	const release = await attempt(options, `/repos/${options.fullName}/releases/latest`, releaseSchema);
	if (release.warning !== null) {
		warnings.push(release.warning);
	}
	let latestRelease: RepositoryRelease | null =
		release.value === null
			? null
			: {
					tag: release.value.tag_name,
					url: release.value.html_url,
					publishedAt: release.value.published_at,
					commitsSince: null,
					compareUrl: null,
				};
	if (latestRelease === null && release.warning === null) {
		const tags = await attempt(options, `/repos/${options.fullName}/tags?per_page=100`, tagsSchema);
		if (tags.warning !== null) {
			warnings.push(tags.warning);
		}
		const tag = tags.value === null ? null : latestVersionTag(tags.value);
		if (tag !== null) {
			latestRelease = {
				tag,
				url: `${options.repositoryUrl.replace(/\/$/u, '')}/releases/tag/${encodeURIComponent(tag)}`,
				publishedAt: null,
				commitsSince: null,
				compareUrl: null,
			};
		}
	}
	const checks = await attempt(
		options,
		`/repos/${options.fullName}/commits/${encodeURIComponent(options.branch)}/check-runs?per_page=100`,
		checksSchema,
	);
	if (checks.warning !== null) {
		warnings.push(checks.warning);
	}
	const deployments = await attempt(options, `/repos/${options.fullName}/deployments?per_page=1`, deploymentListSchema);
	if (deployments.warning !== null) {
		warnings.push(deployments.warning);
	}
	let deployment: RepositoryMetadata['deployment'] = null;
	const latest = deployments.value?.[0];
	if (latest !== undefined) {
		const statuses = await attempt(
			options,
			`/repos/${options.fullName}/deployments/${latest.id}/statuses?per_page=1`,
			deploymentStatusListSchema,
		);
		if (statuses.warning !== null) {
			warnings.push(statuses.warning);
		}
		const status = statuses.value?.[0];
		if (status !== undefined) {
			deployment = {environment: latest.environment, state: status.state, createdAt: status.created_at};
		}
	}
	if (latestRelease !== null) {
		const compare = await attempt(
			options,
			`/repos/${options.fullName}/compare/${encodeURIComponent(latestRelease.tag)}...${encodeURIComponent(options.branch)}`,
			compareSchema,
		);
		if (compare.warning !== null) {
			warnings.push(compare.warning);
		}
		if (compare.value !== null) {
			latestRelease = {...latestRelease, commitsSince: compare.value.ahead_by, compareUrl: compare.value.html_url};
		}
	}
	return {
		metadata: {
			latestRelease,
			checks: checks.value === null ? 'none' : classifyChecks(checks.value.check_runs),
			deployment,
		},
		warnings,
	};
}
