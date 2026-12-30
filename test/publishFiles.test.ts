import {readFileSync, writeFileSync} from 'node:fs';
import {readFile, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

import {expect, test, vi, type TestContext} from 'vitest';

import {ensureUnchanged, publish, RecoveryRequired, snapshot} from '../src/publishFiles.js';

import {temporary} from './temporary.js';

async function transaction(context: TestContext) {
	const root = await temporary(context);
	const name = 'package.json';
	const path = join(root, name);
	await writeFile(path, 'original', {mode: 0o600});
	const original = await snapshot(path);
	if (!original) {
		throw new Error('Missing fixture manifest');
	}
	const change = {path: name, original, updated: {...original, bytes: Buffer.from('updated')}};
	const baseline = new Map([[name, original]]);
	const {signal} = new AbortController();
	return {root, path, signal, original, commit: () => publish(root, [change], baseline, join(root, 'backup'), signal)};
}

test('preflight refuses concurrent edits and files outside the expected path', async (context) => {
	const {root, path, commit} = await transaction(context);
	await writeFile(path, 'edited');
	await expect(commit()).rejects.toThrow('File changed during the update');
	expect(await readFile(path, 'utf8')).toBe('edited');
	const link = join(root, 'alias');
	await symlink(path, link);
	await expect(snapshot(link)).rejects.toThrow('Not a regular file');
	await expect(ensureUnchanged(path, null)).rejects.toThrow('File changed during the update');
});

test('interruption after promotion restores the original content and mode', async (context) => {
	const {path, signal, original, commit} = await transaction(context);
	vi.spyOn(signal, 'throwIfAborted').mockImplementation(() => {
		if (readFileSync(path, 'utf8') === 'updated') {
			throw new Error('interrupted');
		}
	});
	await expect(commit()).rejects.toThrow('interrupted');
	expect(await snapshot(path)).toEqual(original);
});

test('rollback preserves a concurrent edit and identifies the recovery backup', async (context) => {
	const {root, path, signal, commit} = await transaction(context);
	vi.spyOn(signal, 'throwIfAborted').mockImplementation(() => {
		if (readFileSync(path, 'utf8') === 'updated') {
			writeFileSync(path, 'concurrent edit');
			throw new Error('interrupted');
		}
	});
	const result = commit();
	await expect(result).rejects.toBeInstanceOf(RecoveryRequired);
	await expect(result).rejects.toThrow(`Originals: ${join(root, 'backup')}`);
	expect(await readFile(path, 'utf8')).toBe('concurrent edit');
});
