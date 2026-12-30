import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

import {expect, test} from 'vitest';

import {configSchema} from '../src/config.js';
import {discover} from '../src/project.js';

import {temporary} from './temporary.js';

test('npm workspace ownership respects exclusions and keeps conflicting members out of the scan', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'package.json'), JSON.stringify({workspaces: {packages: ['./apps/*/', '!apps/independent']}}));
	for (const [name, manifest] of Object.entries({
		web: {packageManager: 'npm@12'},
		nested: {workspaces: ['packages/*']},
		conflict: {packageManager: 'pnpm@12'},
		independent: {packageManager: 'pnpm@12'},
		ignored: {packageManager: 'unknown'},
	})) {
		const path = join(root, 'apps', name);
		await mkdir(path, {recursive: true});
		await writeFile(join(path, 'package.json'), JSON.stringify(manifest));
	}
	const config = configSchema.parse({exclude: ['apps/ignored'], verifyByProject: {'.': ['npm', 'test']}});
	const {projects, problems} = await discover(root, config);
	expect(projects.map(({path, scope}) => [path, scope.path, scope.manager])).toEqual([
		['.', '.', 'npm'],
		['apps/independent', 'apps/independent', 'pnpm'],
		['apps/web', '.', 'npm'],
	]);
	expect(projects[2]?.scope.verify).toEqual(['npm', 'test']);
	expect(problems).toHaveLength(2);
	expect(problems.find(({project}) => project === 'apps/nested')?.message).toContain('Nested workspace');
	expect(problems.find(({project}) => project === 'apps/conflict')?.message).toContain('conflicting manager');
});

test.for([
	{manifest: {packageManager: 'invalid'}, error: 'Invalid packageManager'},
	{manifest: {packageManager: 'yarn@4'}, error: 'Unsupported or conflicting'},
	{manifest: {packageManager: 'pnpm@12', workspaces: ['apps/*']}, error: 'must use pnpm-workspace.yaml'},
	{manifest: {}, workspace: 'sharedWorkspaceLockfile: false', error: 'separate lockfiles'},
])('discovery reports $error', async ({manifest, workspace, error}, context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
	if (workspace !== undefined) {
		await writeFile(join(root, 'pnpm-workspace.yaml'), workspace);
	}
	const {projects, problems} = await discover(root, configSchema.parse({}));
	expect(projects).toEqual([]);
	expect(problems[0]?.message).toContain(error);
});
