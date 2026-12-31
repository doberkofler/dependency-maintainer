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

export type GitReadiness = {
	/** True when dependency updates can commit and push from this checkout. */
	readonly ready: boolean;
	readonly state: GitReadinessState;
	readonly branch: string | null;
	readonly upstream: string | null;
	readonly ahead: number;
	readonly behind: number;
	/** Short issue label for repository lists; empty when ready. */
	readonly summary: string;
	/** Exact reason updates are blocked; empty when ready. */
	readonly reason: string;
	/** Suggested remediation; empty when ready. */
	readonly suggestion: string;
};

function ready(branch: string | null, upstream: string | null, ahead = 0, behind = 0): GitReadiness {
	return {ready: true, state: 'ready', branch, upstream, ahead, behind, summary: '', reason: '', suggestion: ''};
}

function blocked(
	state: Exclude<GitReadinessState, 'ready'>,
	branch: string | null,
	upstream: string | null,
	ahead: number,
	behind: number,
	summary: string,
	reason: string,
	suggestion: string,
): GitReadiness {
	return {ready: false, state, branch, upstream, ahead, behind, summary, reason, suggestion};
}

function plural(count: number, singular: string, pluralValue = `${singular}s`): string {
	return `${count} ${count === 1 ? singular : pluralValue}`;
}

async function git(directory: string, args: readonly string[], signal: AbortSignal): Promise<string> {
	return await runCommand(['git', '-C', directory, ...args], {cwd: directory, signal, timeoutMs: GIT_TIMEOUT_MS});
}

/**
 * Inspects whether a local checkout can accept a dependency update and push it.
 *
 * The checks mirror the update safety gate: a clean tracked working tree on a
 * branch whose HEAD matches its configured upstream. Untracked files are ignored
 * because updates and the safety gate leave them untouched.
 */
export async function gitReadiness(directory: string, signal: AbortSignal): Promise<GitReadiness> {
	let inside: string;
	try {
		inside = (await git(directory, ['rev-parse', '--is-inside-work-tree'], signal)).trim();
	} catch {
		signal.throwIfAborted();
		return blocked(
			'not-git',
			null,
			null,
			0,
			0,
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
			'Not a Git working copy',
			`Expected a Git working copy: ${directory}.`,
			'Configure or discover a Git checkout, or clone the repository.',
		);
	}
	let branch: string;
	try {
		branch = (await git(directory, ['symbolic-ref', '--short', '-q', 'HEAD'], signal)).trim();
	} catch {
		signal.throwIfAborted();
		return blocked(
			'detached',
			null,
			null,
			0,
			0,
			'Detached HEAD',
			'HEAD is detached, so there is no branch to push.',
			'Check out a branch first.',
		);
	}
	let upstream: string;
	try {
		upstream = (await git(directory, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], signal)).trim();
	} catch {
		signal.throwIfAborted();
		return blocked(
			'no-upstream',
			branch,
			null,
			0,
			0,
			`Branch ${branch} has no upstream`,
			`Branch ${branch} has no upstream branch.`,
			'Set an upstream branch before updating.',
		);
	}
	try {
		const status = await git(directory, ['status', '--porcelain', '--untracked-files=no'], signal);
		const changes = status.split('\n').filter((line) => line.trim().length > 0).length;
		if (changes > 0) {
			return blocked(
				'uncommitted',
				branch,
				upstream,
				0,
				0,
				plural(changes, 'uncommitted change'),
				`Working tree has ${plural(changes, 'uncommitted change')}.`,
				'Commit or stash them first.',
			);
		}
	} catch {
		signal.throwIfAborted();
		return blocked(
			'unavailable',
			branch,
			upstream,
			0,
			0,
			'Git status unavailable',
			'Could not inspect the working tree status.',
			'Check the checkout and refresh.',
		);
	}
	let ahead = 0;
	let behind = 0;
	try {
		const counts = (await git(directory, ['rev-list', '--left-right', '--count', `HEAD...@{u}`], signal)).trim();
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
			`Cannot compare ${branch} with ${upstream}`,
			`Could not compare ${branch} with ${upstream}: ${detail}`,
			'Check the upstream branch and refresh.',
		);
	}
	if (ahead > 0 && behind > 0) {
		return blocked(
			'diverged',
			branch,
			upstream,
			ahead,
			behind,
			`${ahead} ahead, ${behind} behind ${upstream}`,
			`Branch ${branch} has diverged from ${upstream}: ${plural(ahead, 'unpushed commit')} and ${plural(behind, 'incoming commit')}.`,
			'Push or reconcile the commits first.',
		);
	}
	if (ahead > 0) {
		return blocked(
			'ahead',
			branch,
			upstream,
			ahead,
			behind,
			plural(ahead, 'unpushed commit'),
			`Branch ${branch} has ${plural(ahead, 'unpushed commit')} relative to ${upstream}.`,
			'Push or reconcile it first.',
		);
	}
	if (behind > 0) {
		return blocked(
			'behind',
			branch,
			upstream,
			ahead,
			behind,
			`${plural(behind, 'commit')} behind ${upstream}`,
			`Branch ${branch} is ${plural(behind, 'commit')} behind ${upstream}.`,
			'Pull or reconcile it first.',
		);
	}
	return ready(branch, upstream, ahead, behind);
}
