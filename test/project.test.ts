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

test('verification scripts are detected with verify preferred and ci as a warned fallback', async (context) => {
	const cases = [
		{
			manager: 'npm@12',
			scripts: {verify: 'npm test'},
			verify: ['npm', 'run', 'verify'],
			source: 'verify',
			warning: null,
		},
		{
			manager: 'pnpm@12',
			scripts: {ci: 'pnpm test'},
			verify: ['pnpm', 'run', 'ci'],
			source: 'ci',
			warning: 'No "verify" script found; using the "ci" script. Prefer a "verify" script for consistent local and CI verification.',
		},
		{
			manager: 'npm@12',
			scripts: {test: 'npm test'},
			verify: undefined,
			source: undefined,
			warning: 'No "verify" or "ci" script found. Add a "verify" script or configure verification to enable automatic updates.',
		},
	];
	for (const item of cases) {
		const root = await temporary(context);
		await writeFile(join(root, 'package.json'), JSON.stringify({packageManager: item.manager, scripts: item.scripts}));
		const {projects} = await discover(root, configSchema.parse({}));
		expect(projects[0]?.scope.verify).toEqual(item.verify);
		expect(projects[0]?.scope.verifySource).toBe(item.source);
		expect(projects[0]?.scope.verifyWarning ?? null).toBe(item.warning);
	}
	const root = await temporary(context);
	await writeFile(join(root, 'package.json'), JSON.stringify({packageManager: 'npm@12', scripts: {verify: 'npm test', ci: 'npm test'}}));
	const {projects} = await discover(root, configSchema.parse({verify: ['node', '-e', '']}));
	expect(projects[0]?.scope.verify).toEqual(['node', '-e', '']);
	expect(projects[0]?.scope.verifySource).toBe('configured');
	expect(projects[0]?.scope.verifyWarning).toBeUndefined();
});

test('pnpm workspace catalogs resolve default and named dependency references', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'package.json'), JSON.stringify({name: 'root', private: true, packageManager: 'pnpm@12'}));
	await writeFile(
		join(root, 'pnpm-workspace.yaml'),
		'packages:\n  - packages/*\n\ncatalog:\n  zod: 4.6.7\n\ncatalogs:\n  legacy:\n    typescript: 7.1.2\n',
	);
	const path = join(root, 'packages', 'app');
	await mkdir(path, {recursive: true});
	await writeFile(
		join(path, 'package.json'),
		JSON.stringify({name: 'app', dependencies: {zod: 'catalog:'}, devDependencies: {typescript: 'catalog:legacy', other: '^1.0.0'}}),
	);
	const {projects, problems} = await discover(root, configSchema.parse({}));
	expect(problems).toEqual([]);
	const app = projects.find((project) => project.path === 'packages/app');
	expect(app?.manifest.dependencies).toEqual({zod: '4.6.7'});
	expect(app?.manifest.devDependencies).toEqual({typescript: '7.1.2', other: '^1.0.0'});
	expect(app?.catalogReferences).toEqual([
		{section: 'dependencies', package: 'zod', catalog: 'default', reference: 'catalog:', declared: '4.6.7'},
		{section: 'devDependencies', package: 'typescript', catalog: 'legacy', reference: 'catalog:legacy', declared: '7.1.2'},
	]);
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
