import {chmod, lstat, mkdtemp, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';

import {errorMessage, isMissing} from './config.js';

export type Snapshot = {readonly bytes: Buffer; readonly mode: number};
export type Change = {readonly path: string; readonly original: Snapshot; readonly updated: Snapshot};

export class RecoveryRequired extends Error {}

export async function snapshot(path: string): Promise<Snapshot | null> {
	try {
		const info = await lstat(path);
		if (!info.isFile() || (await realpath(path)) !== path) {
			throw new Error(`Not a regular file at its expected location: ${path}`);
		}
		return {bytes: await readFile(path), mode: info.mode & 0o777};
	} catch (error) {
		if (isMissing(error)) {
			return null;
		}
		throw error;
	}
}

export async function ensureUnchanged(path: string, expected: Snapshot | null): Promise<void> {
	const current = await snapshot(path);
	if (current === null && expected === null) {
		return;
	}
	if (!current || !expected || current.mode !== expected.mode || !current.bytes.equals(expected.bytes)) {
		throw new Error(`File changed during the update: ${path}`);
	}
}

async function replace(path: string, value: Snapshot, expected: Snapshot): Promise<void> {
	const directory = await mkdtemp(join(dirname(path), '.dependency-maintainer-'));
	const temporary = join(directory, 'replacement');
	try {
		await writeFile(temporary, value.bytes);
		await chmod(temporary, value.mode);
		await ensureUnchanged(path, expected);
		await rename(temporary, path);
	} finally {
		// Directory cleanup must not hide a successful rename from the rollback.
		await rm(directory, {force: true, recursive: true}).catch(() => undefined);
	}
}

export async function publish(
	root: string,
	changes: readonly Change[],
	baseline: ReadonlyMap<string, Snapshot | null>,
	backupDirectory: string,
	signal: AbortSignal,
): Promise<void> {
	const promoted: Change[] = [];
	for (const [path, original] of baseline) {
		await ensureUnchanged(join(root, path), original);
	}
	try {
		for (const change of changes) {
			signal.throwIfAborted();
			await replace(join(root, change.path), change.updated, change.original);
			promoted.push(change);
		}
		signal.throwIfAborted();
	} catch (error) {
		const failures: string[] = [];
		for (const change of promoted.reverse()) {
			try {
				await replace(join(root, change.path), change.original, change.updated);
			} catch (restoreError) {
				failures.push(errorMessage(restoreError));
			}
		}
		if (failures.length > 0) {
			throw new RecoveryRequired(
				`Update failed: ${errorMessage(error)}\nRollback failed: ${failures.join('\n')}\nOriginals: ${backupDirectory}`,
				{
					cause: error,
				},
			);
		}
		throw error;
	}
}
