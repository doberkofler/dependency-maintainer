import {runCommand} from './command.js';
import {type FleetRepository} from './fleet.js';

export type RepositoryChanges = {
	readonly repository: string;
	readonly files: readonly string[];
	readonly diff: string;
};

function trackedProjectFiles(repository: FleetRepository): readonly string[] {
	const files = new Set<string>();
	for (const project of repository.projects) {
		files.add(project.path === '.' ? 'package.json' : `${project.path}/package.json`);
		if (project.lockfile !== null) {
			files.add(project.workspace === '.' ? project.lockfile : `${project.workspace}/${project.lockfile}`);
		}
	}
	return [...files].sort((left, right) => left.localeCompare(right, 'en'));
}

/**
 * Returns uncommitted manifest and lockfile changes relative to HEAD.
 *
 * The checkout is never modified. Git's exit and diagnostic output is kept
 * intact so a missing repository or invalid checkout is visible in the UI.
 */
export async function repositoryChanges(localPath: string, repository: FleetRepository, signal: AbortSignal): Promise<RepositoryChanges> {
	const files = trackedProjectFiles(repository);
	if (files.length === 0) {
		throw new Error(`No npm or pnpm project files are available to inspect in ${repository.name}.`);
	}
	let diff: string;
	try {
		diff = await runCommand(['git', '-C', localPath, 'diff', 'HEAD', '--no-ext-diff', '--no-color', '--', ...files], {
			cwd: localPath,
			signal,
		});
	} catch {
		signal.throwIfAborted();
		diff = await runCommand(['git', '-C', localPath, 'diff', '--no-ext-diff', '--no-color', '--', ...files], {
			cwd: localPath,
			signal,
		});
	}
	if (diff.trim() === '') {
		return {repository: repository.name, files: [], diff: ''};
	}
	const changed = await runCommand(['git', '-C', localPath, 'diff', '--name-only', 'HEAD', '--', ...files], {
		cwd: localPath,
		signal,
	});
	return {
		repository: repository.name,
		files: changed
			.split('\n')
			.map((file) => file.trim())
			.filter((file) => file.length > 0),
		diff,
	};
}
