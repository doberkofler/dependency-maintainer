import {execFile} from 'node:child_process';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';

import {expect, test} from 'vitest';

import {configSchema} from '../src/config.js';
import {blockingProblems, discover} from '../src/project.js';

import {temporary} from './temporary.js';

const exec = promisify(execFile);

async function git(root: string, ...args: string[]): Promise<void> {
	await exec('git', args, {cwd: root, env: {...process.env}});
}

async function initializeGit(root: string): Promise<void> {
	await git(root, 'init', '-b', 'main');
	await git(root, 'add', '.');
	await git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-m', 'fixture');
}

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
	const {projects, unsupported, problems} = await discover(root, config);
	expect(projects.map(({path, scope}) => [path, scope.path, scope.manager])).toEqual([
		['.', '.', 'npm'],
		['apps/independent', 'apps/independent', 'pnpm'],
		['apps/web', '.', 'npm'],
	]);
	expect(projects[2]?.scope.verify).toEqual(['npm', 'test']);
	expect(problems).toHaveLength(2);
	expect(problems.find(({project}) => project === 'apps/nested')?.message).toContain('Nested workspace');
	expect(problems.find(({project}) => project === 'apps/conflict')?.message).toContain('conflicting manager');
	expect(unsupported.map(({path, manager}) => ({path, manager}))).toEqual([
		{path: 'apps/conflict', manager: 'pnpm'},
		{path: 'apps/nested', manager: 'npm'},
	]);
	expect(unsupported[0]?.reason).toContain('conflicting manager');
	expect(unsupported[1]?.reason).toContain('Nested workspace');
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
])('discovery reports $error with a structured diagnostic', async ({manifest, workspace, error}, context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
	if (workspace !== undefined) {
		await writeFile(join(root, 'pnpm-workspace.yaml'), workspace);
	}
	const {projects, unsupported, problems} = await discover(root, configSchema.parse({}));
	expect(projects).toEqual([]);
	expect(problems[0]?.message).toContain(error);
	expect(problems[0]?.severity).toBe('error');
	expect(problems[0]?.code).toMatch(/invalid-|unsupported-manager|workspace-conflict/);
	expect(problems[0]?.suggestion.length).toBeGreaterThan(0);
	expect(unsupported).toHaveLength(1);
	expect(unsupported[0]).toMatchObject({path: '.', reason: problems[0]?.message});
	expect(unsupported[0]?.manager === null || typeof unsupported[0]?.manager === 'string').toBe(true);
});

test('pnpm workspace settings without packages do not claim nested standalone projects', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'package.json'), JSON.stringify({name: 'root', private: true, packageManager: 'pnpm@12'}));
	await writeFile(join(root, 'pnpm-workspace.yaml'), 'minimumReleaseAge: 1440\n');
	for (const [directory, manifest] of Object.entries({
		'examples/typescript': {name: 'example', packageManager: 'npm@12'},
		'examples/unmanaged': {name: 'unmanaged'},
	})) {
		const path = join(root, directory);
		await mkdir(path, {recursive: true});
		await writeFile(join(path, 'package.json'), JSON.stringify(manifest));
	}
	const auto = await discover(root, configSchema.parse({}));
	expect(auto.projects.map(({path, scope}) => [path, scope.path, scope.manager])).toEqual([
		['.', '.', 'pnpm'],
		['examples/typescript', 'examples/typescript', 'npm'],
	]);
	expect(auto.unsupported).toEqual([{path: 'examples/unmanaged', manager: null, reason: 'No npm or pnpm manager evidence.'}]);
	expect(auto.problems.map(({project, code}) => ({project, code}))).toEqual([{project: 'examples/unmanaged', code: 'unsupported-manager'}]);
	const workspace = await discover(root, configSchema.parse({discovery: {mode: 'workspace'}}));
	expect(workspace.projects.map(({path}) => path)).toEqual(['.']);
	expect(workspace.problems).toEqual([]);
});

test('discovery retains manifest projects without manager evidence as unsupported entries', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'package.json'), JSON.stringify({dependencies: {eslint: '7.22.0'}}));
	const example = join(root, 'examples', 'electron-test');
	await mkdir(example, {recursive: true});
	await writeFile(join(example, 'package.json'), JSON.stringify({devDependencies: {eslint: '7.22.0'}}));
	const broken = join(root, 'broken');
	await mkdir(broken, {recursive: true});
	await writeFile(join(broken, 'package.json'), '{ invalid json');
	const {projects, unsupported, problems} = await discover(root, configSchema.parse({}));
	expect(projects).toEqual([]);
	expect(unsupported.map(({path, manager}) => ({path, manager}))).toEqual([
		{path: '.', manager: null},
		{path: 'broken', manager: null},
		{path: 'examples/electron-test', manager: null},
	]);
	expect(unsupported[0]?.reason).toBe('No npm or pnpm manager evidence.');
	expect(unsupported[1]?.reason).toContain('JSON');
	expect(unsupported[2]?.reason).toBe('No npm or pnpm manager evidence.');
	expect(problems.map(({project}) => project).sort()).toEqual(['.', 'broken', 'examples/electron-test']);
});

test('Git-aware discovery skips ignored projects and nested repositories while reporting informational diagnostics', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, '.gitignore'), 'ignored/\n');
	await writeFile(join(root, 'package.json'), JSON.stringify({packageManager: 'npm@12', scripts: {verify: 'npm test'}}));
	for (const directory of ['tracked', 'untracked', 'ignored', 'nested']) {
		await mkdir(join(root, directory), {recursive: true});
		await writeFile(join(root, directory, 'package.json'), JSON.stringify({packageManager: 'npm@12', scripts: {verify: 'npm test'}}));
	}
	await mkdir(join(root, 'nested', '.git'));
	await initializeGit(root);
	const {projects, problems} = await discover(root, configSchema.parse({}));
	expect(projects.map(({path}) => path)).toEqual(['.', 'tracked', 'untracked']);
	expect(problems.map(({project, code, severity}) => ({project, code, severity}))).toEqual([
		{project: 'ignored', code: 'gitignored-project', severity: 'info'},
		{project: 'nested', code: 'nested-repository', severity: 'info'},
	]);
	expect(blockingProblems(problems)).toEqual([]);

	const nested = await discover(root, configSchema.parse({discovery: {includeNestedRepositories: true}}));
	expect(nested.projects.map(({path}) => path)).toEqual(['.', 'nested', 'tracked', 'untracked']);
	expect(nested.problems.map(({project, code}) => ({project, code}))).toEqual([{project: 'ignored', code: 'gitignored-project'}]);

	const recursive = await discover(root, configSchema.parse({discovery: {respectGitignore: false, includeNestedRepositories: true}}));
	expect(recursive.projects.map(({path}) => path)).toEqual(['.', 'ignored', 'nested', 'tracked', 'untracked']);
});

test('workspace discovery mode limits scanning to the root and declared workspace members', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'package.json'), JSON.stringify({private: true, packageManager: 'pnpm@12', scripts: {verify: 'pnpm test'}}));
	await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n  - evaluation/harness\n');
	for (const directory of ['packages/app', 'evaluation/harness']) {
		await mkdir(join(root, directory), {recursive: true});
		await writeFile(join(root, directory, 'package.json'), JSON.stringify({name: directory, private: true}));
	}
	await mkdir(join(root, 'test/fixtures/broken'), {recursive: true});
	await writeFile(join(root, 'test/fixtures/broken/package.json'), '{ invalid json');
	const auto = await discover(root, configSchema.parse({}));
	expect(blockingProblems(auto.problems).map(({project}) => project)).toEqual(['test/fixtures/broken']);
	const workspace = await discover(root, configSchema.parse({discovery: {mode: 'workspace'}}));
	expect(workspace.problems).toEqual([]);
	expect(workspace.projects.map(({path}) => path)).toEqual(['.', 'evaluation/harness', 'packages/app']);
	expect(workspace.projects[0]?.scope.verify).toEqual(['pnpm', 'run', 'verify']);
});
