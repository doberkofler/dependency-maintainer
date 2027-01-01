import {runCommand} from './command.js';

const GIT_TIMEOUT_MS = 30_000;

export type GitReadinessState =
	| 'ready'
	| 'unavailable'
	| 'not-git'
	| 'detached'
	| 'no-upstream'
	| 'uncommitted'
	| 'ahead'
	| 'behind'
	| 'diverged';

export type GitReadinessOptions = {
	readonly gitConfig?: readonly string[];
	readonly onOutput?: (line: string) => void;
};

export type GitReadiness = {
	/** True when dependency updates can commit and push from this checkout. */
	readonly ready: boolean;
	readonly state: GitReadinessState;
	readonly branch: string | null;
	readonly upstream: string | null;
	readonly ahead: number;
	readonly behind: number;
	/** Number of files with staged changes. */
	readonly staged: number;
	/** Number of files with unstaged modifications or deletions. */
	readonly modified: number;
	/** Number of untracked files; these warn but do not block updates. */
	readonly untracked: number;
	/** Short issue label for repository lists; empty when ready. */
	readonly summary: string;
	/** Exact reason updates are blocked; empty when ready. */
	readonly reason: string;
	/** Suggested remediation; empty when ready. */
	readonly suggestion: string;
};

type StatusCounts = {readonly staged: number; readonly modified: number; readonly untracked: number};
const NO_STATUS: StatusCounts = {staged: 0, modified: 0, untracked: 0};

function ready(branch: string | null, upstream: string | null, ahead: number, behind: number, status: StatusCounts): GitReadiness {
	return {
		ready: true,
		state: 'ready',
		branch,
		upstream,
		ahead,
		behind,
		staged: status.staged,
		modified: status.modified,
		untracked: status.untracked,
		summary: '',
		reason: '',
		suggestion: '',
	};
}

function blocked(
	state: Exclude<GitReadinessState, 'ready'>,
	branch: string | null,
	upstream: string | null,
	ahead: number,
	behind: number,
	status: StatusCounts,
	summary: string,
	reason: string,
	suggestion: string,
): GitReadiness {
	return {
		ready: false,
		state,
		branch,
		upstream,
		ahead,
		behind,
		staged: status.staged,
		modified: status.modified,
		untracked: status.untracked,
		summary,
		reason,
		suggestion,
	};
}

function plural(count: number, singular: string, pluralValue = `${singular}s`): string {
	return `${count} ${count === 1 ? singular : pluralValue}`;
}

async function git(directory: string, args: readonly string[], signal: AbortSignal, options: GitReadinessOptions = {}): Promise<string> {
	options.onOutput?.(`$ git ${args.join(' ')}`);
	return await runCommand(['git', ...(options.gitConfig ?? []), '-C', directory, ...args], {
		cwd: directory,
		signal,
		timeoutMs: GIT_TIMEOUT_MS,
		...(options.onOutput === undefined ? {} : {onOutput: options.onOutput}),
	});
}

function parseStatus(output: string): StatusCounts {
	let staged = 0;
	let modified = 0;
	let untracked = 0;
	const entries = output.split('\0');
	for (let index = 0; index < entries.length; index++) {
		const entry = entries[index];
		if (!entry) {
			continue;
		}
		const code = entry.slice(0, 2);
		if (code === '??') {
			untracked++;
			continue;
		}
		if (code[0] !== ' ') {
			staged++;
		}
		if (code[1] !== ' ') {
			modified++;
		}
		if (code[0] === 'R' || code[0] === 'C') {
			index++;
		}
	}
	return {staged, modified, untracked};
}

async function workingTreeStatus(directory: string, signal: AbortSignal, options: GitReadinessOptions): Promise<StatusCounts | null> {
	try {
		return parseStatus(await git(directory, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], signal, options));
	} catch {
		signal.throwIfAborted();
		return null;
	}
}

/**
 * Fetches the configured upstream branch and updates its local remote-tracking ref.
 *
 * Only the tracking ref is changed; the local branch, index, and working tree are
 * left untouched.
 */
export async function refreshUpstream(
	directory: string,
	branch: string,
	upstream: string,
	signal: AbortSignal,
	options: GitReadinessOptions = {},
): Promise<void> {
	const remote = (await git(directory, ['config', '--get', `branch.${branch}.remote`], signal, options)).trim();
	const merge = (await git(directory, ['config', '--get', `branch.${branch}.merge`], signal, options)).trim();
	const tracking = (await git(directory, ['rev-parse', '--symbolic-full-name', '@{u}'], signal, options)).trim();
	if (!remote || !merge || !tracking) {
		throw new Error(`Could not resolve the remote branch for ${upstream}.`);
	}
	await git(directory, ['fetch', '--no-tags', remote, `+${merge}:${tracking}`], signal, options);
}

function uncommittedSummary(status: StatusCounts): string {
	return plural(status.staged + status.modified, 'uncommitted change');
}

function uncommittedReason(status: StatusCounts): string {
	const changes = status.staged + status.modified;
	const detail =
		status.staged > 0 && status.modified > 0
			? ` (${plural(status.staged, 'staged change')}, ${plural(status.modified, 'modified change')})`
			: '';
	return `Working tree has ${plural(changes, 'uncommitted change')}${detail}.`;
}

/**
 * Inspects whether a local checkout can accept a dependency update and push it.
 *
 * The checks mirror the update safety gate: a clean tracked working tree on a
 * branch whose HEAD matches its configured upstream. The upstream is fetched
 * before comparison so stale remote-tracking refs do not hide incoming commits.
 * Untracked files are reported but do not block because updates and the safety
 * gate leave them untouched.
 */
export async function gitReadiness(directory: string, signal: AbortSignal, options: GitReadinessOptions = {}): Promise<GitReadiness> {
	let inside: string;
	try {
		inside = (await git(directory, ['rev-parse', '--is-inside-work-tree'], signal, options)).trim();
	} catch {
		signal.throwIfAborted();
		return blocked(
			'not-git',
			null,
			null,
			0,
			0,
			NO_STATUS,
			'Not a Git working copy',
			`Expected a Git working copy: ${directory}.`,
			'Configure or discover a Git checkout, or clone the repository.',
		);
	}
	if (inside !== 'true') {
		return blocked(
			'not-git',
			null,
			null,
			0,
			0,
			NO_STATUS,
			'Not a Git working copy',
			`Expected a Git working copy: ${directory}.`,
			'Configure or discover a Git checkout, or clone the repository.',
		);
	}
	const status = await workingTreeStatus(directory, signal, options);
	if (status === null) {
		return blocked(
			'unavailable',
			null,
			null,
			0,
			0,
			NO_STATUS,
			'Git status unavailable',
			'Could not inspect the working tree status.',
			'Check the checkout and refresh.',
		);
	}
	let branch: string;
	try {
		branch = (await git(directory, ['symbolic-ref', '--short', '-q', 'HEAD'], signal, options)).trim();
	} catch {
		signal.throwIfAborted();
		return blocked(
			'detached',
			null,
			null,
			0,
			0,
			status,
			'Detached HEAD',
			'HEAD is detached, so there is no branch to push.',
			'Check out a branch first.',
		);
	}
	let upstream: string;
	try {
		upstream = (await git(directory, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], signal, options)).trim();
	} catch {
		signal.throwIfAborted();
		return blocked(
			'no-upstream',
			branch,
			null,
			0,
			0,
			status,
			`Branch ${branch} has no upstream`,
			`Branch ${branch} has no upstream branch.`,
			'Set an upstream branch before updating.',
		);
	}
	try {
		await refreshUpstream(directory, branch, upstream, signal, options);
	} catch (error) {
		signal.throwIfAborted();
		const detail = error instanceof Error ? error.message : String(error);
		return blocked(
			'unavailable',
			branch,
			upstream,
			0,
			0,
			status,
			`Cannot fetch ${upstream}`,
			`Could not refresh ${upstream}: ${detail}`,
			'Check the remote and try again.',
		);
	}
	let ahead = 0;
	let behind = 0;
	try {
		const counts = (await git(directory, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'], signal, options)).trim();
		const match = /^(\d+)\s+(\d+)$/u.exec(counts);
		if (!match) {
			throw new Error(`Unexpected rev-list output: ${counts}`);
		}
		ahead = Number(match[1]);
		behind = Number(match[2]);
	} catch (error) {
		signal.throwIfAborted();
		const detail = error instanceof Error ? error.message : String(error);
		return blocked(
			'unavailable',
			branch,
			upstream,
			0,
			0,
			status,
			`Cannot compare ${branch} with ${upstream}`,
			`Could not compare ${branch} with ${upstream}: ${detail}`,
			'Check the upstream branch and refresh.',
		);
	}
	const dirty = status.staged + status.modified > 0;
	const summaries: string[] = [];
	const reasons: string[] = [];
	const suggestions: string[] = [];
	let state: 'ready' | 'uncommitted' | 'ahead' | 'behind' | 'diverged' = 'ready';
	if (dirty) {
		state = 'uncommitted';
		summaries.push(uncommittedSummary(status));
		reasons.push(uncommittedReason(status));
		suggestions.push('Commit or stash them first.');
	}
	if (ahead > 0 && behind > 0) {
		if (state === 'ready') {
			state = 'diverged';
		}
		summaries.push(`${ahead} ahead, ${behind} behind ${upstream}`);
		reasons.push(
			`Branch ${branch} has diverged from ${upstream}: ${plural(ahead, 'unpushed commit')} and ${plural(behind, 'incoming commit')}.`,
		);
		suggestions.push('Push or reconcile the commits first.');
	} else if (ahead > 0) {
		if (state === 'ready') {
			state = 'ahead';
		}
		summaries.push(plural(ahead, 'unpushed commit'));
		reasons.push(`Branch ${branch} has ${plural(ahead, 'unpushed commit')} relative to ${upstream}.`);
		suggestions.push('Push or reconcile it first.');
	} else if (behind > 0) {
		if (state === 'ready') {
			state = 'behind';
		}
		summaries.push(`${plural(behind, 'commit')} behind ${upstream}`);
		reasons.push(`Branch ${branch} is ${plural(behind, 'commit')} behind ${upstream}.`);
		suggestions.push('Pull or reconcile it first.');
	}
	if (state === 'ready') {
		return ready(branch, upstream, ahead, behind, status);
	}
	return blocked(state, branch, upstream, ahead, behind, status, summaries.join(' · '), reasons.join(' '), suggestions.join(' '));
}
