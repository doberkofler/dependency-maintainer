import {beforeEach, expect, test, vi} from 'vitest';

import {runCommand} from '../src/command.js';
import {configSchema} from '../src/config.js';
import {readLock} from '../src/lockfile.js';
import {type Project, type Scope} from '../src/project.js';
import {scan} from '../src/scan.js';

vi.mock('../src/command.js', () => ({runCommand: vi.fn<typeof runCommand>()}));
vi.mock('../src/lockfile.js', () => ({readLock: vi.fn<typeof readLock>()}));

const SCOPE: Scope = {
	directory: '/app',
	path: '.',
	manager: 'npm',
	workspace: false,
	lockfile: 'package-lock.json',
	verify: ['npm', 'test'],
};
const CONFIG = configSchema.parse({});
const SIGNAL = new AbortController().signal;

function project(declared: string, scope: Scope = SCOPE): Project {
	return {
		directory: scope.directory,
		path: scope.path,
		scope,
		manifest: {dependencies: {lib: declared}, devDependencies: {}, optionalDependencies: {}, peerDependencies: {}},
	};
}

function check(item: Project) {
	return scan({projects: [item], unsupported: [], problems: []}, undefined, CONFIG, SIGNAL);
}

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(readLock).mockResolvedValue(() => ({specifier: '1.0.0', version: '1.0.0'}));
	vi.mocked(runCommand).mockResolvedValue(JSON.stringify({versions: ['1.1.0'], 'dist-tags': {latest: '1.1.0'}}));
});

test.each([
	{current: '0.2.1', latest: '0.2.2', declared: '~0.2.1', replacement: '~0.2.1'},
	{current: '0.2.1', latest: '0.3.0', declared: '^0.2.1', replacement: '^0.3.0'},
	{current: '0.0.1', latest: '0.0.2', declared: '0.0.1', replacement: '0.0.2'},
	{current: '0.80.0', latest: '0.85.0', declared: '^0.80.0', replacement: '^0.85.0'},
	{current: '1.0.0', latest: '2.0.0', declared: '^1.0.0', replacement: '^2.0.0'},
	{current: '14.0.9', latest: '15.0.20', declared: '^14.0.9', replacement: '^15.0.20'},
	{current: '1.0.0', latest: '1.1.0-beta.1', declared: '1.0.0'},
	{current: '1.0.0-beta.1', latest: '1.0.0', declared: '1.0.0-beta.1'},
	{current: '1.0.0', latest: '1.1.0', declared: '>=1.0.0 <1.1.0'},
	{current: '1.0.0', latest: '1.1.0', declared: '~1.0.0', replacement: '~1.1.0'},
])(
	'$declared locked at $current with latest $latest selects supported stable releases',
	async ({current, latest, declared, replacement}) => {
		vi.mocked(readLock).mockResolvedValue(() => ({specifier: declared, version: current}));
		vi.mocked(runCommand).mockResolvedValue(JSON.stringify({versions: [current, latest, 'invalid'], 'dist-tags': {latest}}));
		const report = await check(project(declared));
		expect(report.problems).toEqual([]);
		const expected = replacement === undefined ? {status: 'manual', target: undefined} : {status: 'update', target: latest};
		expect(report.findings).toHaveLength(1);
		expect(report.findings[0]?.status).toBe(expected.status);
		expect(report.findings[0]?.target).toBe(expected.target);
		expect(report.findings[0]?.replacement).toBe(replacement);
	},
);

test('selects the latest stable release when the registry latest is a prerelease', async () => {
	vi.mocked(readLock).mockResolvedValue(() => ({specifier: '^1.0.0', version: '1.0.0'}));
	vi.mocked(runCommand).mockResolvedValue(
		JSON.stringify({versions: ['1.0.0', '1.1.0', '2.0.0-beta.1'], 'dist-tags': {latest: '2.0.0-beta.1'}}),
	);
	const report = await check(project('^1.0.0'));
	expect(report.problems).toEqual([]);
	expect(report.findings[0]).toMatchObject({status: 'update', target: '1.1.0', replacement: '^1.0.0'});
	expect(report.findings[0]?.reason).toContain('Latest 2.0.0-beta.1 requires review.');
});

test('duplicate declarations share a lookup but cannot be updated automatically', async () => {
	const item = project('1.0.0');
	const {findings} = await check({...item, manifest: {...item.manifest, devDependencies: {lib: '1.0.0'}}});
	expect(runCommand).toHaveBeenCalledOnce();
	expect(findings.map(({status, reason}) => [status, reason])).toEqual([
		['manual', 'Declared in multiple install sections.'],
		['manual', 'Declared in multiple install sections.'],
	]);
});

test('an otherwise eligible update requires verification for local application', async () => {
	const {findings} = await check(project('1.0.0', {...SCOPE, verify: undefined}));
	expect(findings[0]).toMatchObject({status: 'manual', target: '1.1.0', reason: 'Configure verification before applying updates.'});
});

test('allows updates without verification when verification is not required', async () => {
	const report = await scan(
		{projects: [project('1.0.0', {...SCOPE, verify: undefined})], unsupported: [], problems: []},
		undefined,
		CONFIG,
		SIGNAL,
		{
			requireVerification: false,
		},
	);
	expect(report.findings[0]).toMatchObject({status: 'update', target: '1.1.0'});
});

test('invalid lock entries, local links and peer-only declarations never cause registry requests', async () => {
	const item = project('1.0.0');
	vi.mocked(readLock).mockResolvedValue((_member, _section, name) => {
		if (name === 'missing') {
			return undefined;
		}
		return {specifier: '1.0.0', version: name === 'linked' ? null : '2.0.0'};
	});
	const {findings, problems} = await check({
		...item,
		manifest: {
			...item.manifest,
			dependencies: {missing: '1.0.0', stale: '1.0.0', linked: '1.0.0', alias: 'npm:lib'},
			peerDependencies: {peer: '*'},
		},
	});
	expect(runCommand).not.toHaveBeenCalled();
	expect(findings.map((itemFinding) => itemFinding.package)).toEqual(['alias', 'linked']);
	expect(findings.every(({status}) => status === 'unsupported')).toBe(true);
	expect(problems.map(({message}) => message)).toEqual([
		expect.stringContaining('missing: No matching'),
		expect.stringContaining('stale: Locked version'),
	]);
});

test('acknowledges unsupported declarations only when package, declaration, and optional project match', async () => {
	const url = 'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz';
	const item: Project = {
		...project('1.0.0'),
		manifest: {dependencies: {xlsx: url, other: url}, devDependencies: {}, optionalDependencies: {}, peerDependencies: {}},
	};
	const config = configSchema.parse({
		acknowledge: [
			{package: 'xlsx', declared: url, project: '.', reason: 'Official CDN distribution.'},
			{package: 'other', declared: 'https://example.test/other.tgz', reason: 'Declaration differs.'},
		],
	});
	const report = await scan({projects: [item], unsupported: [], problems: []}, undefined, config, SIGNAL);
	expect(runCommand).not.toHaveBeenCalled();
	expect(report.findings.map(({package: name, status, reason}) => ({package: name, status, reason}))).toEqual([
		{package: 'other', status: 'unsupported', reason: 'Only registry packages with SemVer declarations are compared.'},
		{package: 'xlsx', status: 'acknowledged', reason: 'Official CDN distribution.'},
	]);
	const wrongProject = configSchema.parse({
		acknowledge: [{package: 'xlsx', declared: url, project: 'packages/app', reason: 'Only in the app project.'}],
	});
	const unmatched = await scan({projects: [item], unsupported: [], problems: []}, undefined, wrongProject, SIGNAL);
	expect(unmatched.findings.find(({package: name}) => name === 'xlsx')?.status).toBe('unsupported');
});

test('peer declarations satisfied by a locked provider are not reported', async () => {
	const dependencies = {zod: '^4.6.7'};
	mockRegistry(dependencies, {zod: {current: '4.6.7'}});
	const item = multiProject(dependencies);
	const report = await check({...item, manifest: {...item.manifest, peerDependencies: {zod: '^4.3.6'}}});
	expect(report.problems).toEqual([]);
	expect(report.findings).toEqual([]);
});

test('peer declarations conflicting with a locked provider require review', async () => {
	const dependencies = {zod: '^4.2.0'};
	mockRegistry(dependencies, {zod: {current: '4.2.0'}});
	const item = multiProject(dependencies);
	const report = await check({...item, manifest: {...item.manifest, peerDependencies: {zod: '^4.3.6'}}});
	expect(report.problems).toEqual([]);
	expect(report.findings).toEqual([
		{
			id: '.:peerDependencies:zod',
			project: '.',
			section: 'peerDependencies',
			package: 'zod',
			declared: '^4.3.6',
			status: 'manual',
			reason: 'Locked zod@4.2.0 does not satisfy the declared peer range ^4.3.6.',
		},
	]);
});

test('invalid registry tags are reported, while already current packages are omitted', async () => {
	vi.mocked(runCommand)
		.mockResolvedValueOnce(JSON.stringify({versions: [], 'dist-tags': {latest: 'invalid'}}))
		.mockResolvedValueOnce(JSON.stringify({versions: [], 'dist-tags': {latest: '1.0.0'}}));
	expect((await check(project('1.0.0'))).problems[0]?.message).toContain('not a SemVer release');
	expect(await check(project('1.0.0'))).toMatchObject({problems: [], findings: []});
});

test.each([
	{exclusions: [], ignoreMissing: false, eligible: false},
	{exclusions: [], ignoreMissing: true, eligible: true},
	{exclusions: ['other', 'lib@2'], ignoreMissing: false, eligible: false},
	{exclusions: ['lib@2 || 1.1.0'], ignoreMissing: false, eligible: true},
])('pnpm missing publication time: exclusions $exclusions, ignoreMissing $ignoreMissing', async ({exclusions, ignoreMissing, eligible}) => {
	const settings: Readonly<Record<string, unknown>> = {
		minimumReleaseAge: 60,
		minimumReleaseAgeExclude: exclusions,
		minimumReleaseAgeIgnoreMissingTime: ignoreMissing,
		referenceTime: '2026-01-01T00:00:00Z',
	};
	vi.mocked(runCommand).mockImplementation((args) => {
		const value = args[1] === 'config' ? settings[args[3] ?? ''] : {versions: ['1.1.0'], 'dist-tags': {latest: '1.1.0'}};
		return Promise.resolve(JSON.stringify(value));
	});
	const {problems, findings} = await check(project('1.0.0', {...SCOPE, manager: 'pnpm', lockfile: 'pnpm-lock.yaml'}));
	expect(problems).toEqual([]);
	expect(findings.map(({target}) => target)).toEqual(eligible ? ['1.1.0'] : []);
	expect(vi.mocked(runCommand).mock.calls.every(([args]) => args.includes('--ignore-workspace'))).toBe(true);
});

test('pnpm policy resolution fails closed if the version cannot be determined', async () => {
	vi.mocked(runCommand).mockResolvedValueOnce('null').mockResolvedValueOnce('unknown');
	const {problems, findings} = await check(project('1.0.0', {...SCOPE, manager: 'pnpm', lockfile: 'pnpm-lock.yaml'}));
	expect(findings).toEqual([]);
	expect(problems[0]?.message).toContain('Cannot determine the pnpm version');
});

type PackageFixture = {
	readonly current: string;
	readonly versions?: readonly string[];
	readonly latest?: string;
	readonly declared?: string;
	readonly peers?: Readonly<Record<string, Readonly<Record<string, string>>>>;
};

function multiProject(dependencies: Readonly<Record<string, string>>): Project {
	return {
		directory: SCOPE.directory,
		path: SCOPE.path,
		scope: SCOPE,
		manifest: {dependencies, devDependencies: {}, optionalDependencies: {}, peerDependencies: {}},
	};
}

function mockRegistry(
	dependencies: Readonly<Record<string, string>>,
	packages: Readonly<Record<string, PackageFixture>>,
	options: {readonly failPeerFor?: string} = {},
): void {
	vi.mocked(readLock).mockResolvedValue((_member, _section, name) => {
		const item = packages[name];
		return item ? {specifier: item.declared ?? dependencies[name] ?? '', version: item.current} : undefined;
	});
	vi.mocked(runCommand).mockImplementation((args) => {
		if (args[1] !== 'view') {
			return Promise.reject(new Error(`Unexpected command: ${args.join(' ')}`));
		}
		const spec = args[2] ?? '';
		if (spec.endsWith('@latest')) {
			const name = spec.slice(0, -'@latest'.length);
			const item = packages[name];
			if (!item) {
				return Promise.reject(new Error(`Unknown package: ${name}`));
			}
			const versions = item.versions ?? [item.current];
			return Promise.resolve(JSON.stringify({versions, 'dist-tags': {latest: item.latest ?? versions.at(-1) ?? item.current}}));
		}
		const separator = spec.lastIndexOf('@');
		const name = spec.slice(0, separator);
		const version = spec.slice(separator + 1);
		if (name === options.failPeerFor) {
			return Promise.reject(new Error('peer registry failure'));
		}
		const peers = packages[name]?.peers?.[version];
		return Promise.resolve(peers === undefined ? '' : JSON.stringify([peers]));
	});
}

test('blocks an eligible update when an installed direct dependency requires an older version', async () => {
	const dependencies = {typescript: '^1.0.0', typedoc: '^0.28.0'};
	mockRegistry(dependencies, {
		typescript: {current: '1.0.0', versions: ['1.0.0', '1.1.0'], latest: '1.1.0'},
		typedoc: {current: '0.28.0', peers: {'0.28.0': {typescript: '<1.1.0'}}},
	});
	const {findings, problems} = await check(multiProject(dependencies));
	expect(problems).toEqual([]);
	expect(findings).toHaveLength(1);
	expect(findings[0]).toMatchObject({
		package: 'typescript',
		status: 'blocked',
		target: '1.1.0',
		reason: 'Blocked by typedoc@0.28.0 requires typescript <1.1.0.',
		peerBlockers: [{package: 'typedoc', version: '0.28.0', range: '<1.1.0', source: 'installed'}],
	});
});

test('blocks an update when the candidate package requires a newer peer than installed', async () => {
	const dependencies = {typescript: '^1.0.0', typedoc: '^0.28.0'};
	mockRegistry(dependencies, {
		typescript: {
			current: '1.0.0',
			versions: ['1.0.0', '1.1.0'],
			latest: '1.1.0',
			peers: {'1.1.0': {typedoc: '>=2.0.0', typescript: '^1.0.0'}},
		},
		typedoc: {current: '0.28.0'},
	});
	const {findings} = await check(multiProject(dependencies));
	expect(findings[0]).toMatchObject({
		package: 'typescript',
		status: 'blocked',
		reason: 'Blocked by typescript@1.1.0 requires typedoc >=2.0.0, but typedoc@0.28.0 is installed.',
		peerBlockers: [{package: 'typedoc', version: '0.28.0', range: '>=2.0.0', source: 'candidate'}],
	});
});

test('blocks a major update and reports the package that prevents it', async () => {
	const dependencies = {typescript: '^6.0.0', typedoc: '^0.28.0'};
	mockRegistry(dependencies, {
		typescript: {current: '6.0.0', versions: ['6.0.0', '7.0.0'], latest: '7.0.0'},
		typedoc: {current: '0.28.0', peers: {'0.28.0': {typescript: '>=5 <7'}}},
	});
	const {findings} = await check(multiProject(dependencies));
	expect(findings[0]).toMatchObject({
		package: 'typescript',
		status: 'blocked',
		target: '7.0.0',
		reason: 'Blocked by typedoc@0.28.0 requires typescript >=5 <7.',
	});
});

test('selects the highest compatible older release when the latest violates a peer range', async () => {
	const dependencies = {typescript: '^1.0.0', typedoc: '^0.28.0'};
	mockRegistry(dependencies, {
		typescript: {current: '1.0.0', versions: ['1.0.0', '1.1.0', '1.2.0'], latest: '1.2.0'},
		typedoc: {current: '0.28.0', peers: {'0.28.0': {typescript: '<1.2.0'}}},
	});
	const {findings} = await check(multiProject(dependencies));
	expect(findings[0]).toMatchObject({package: 'typescript', status: 'update', target: '1.1.0', replacement: '^1.0.0'});
	expect(findings[0]?.reason).toContain('Blocked by typedoc@0.28.0 requires typescript <1.2.0. Selected 1.1.0 instead.');
});

test('selects the highest compatible older release across major versions when the latest violates a peer range', async () => {
	const dependencies = {typescript: '^1.0.0', typedoc: '^0.28.0'};
	mockRegistry(dependencies, {
		typescript: {current: '1.0.0', versions: ['1.0.0', '1.1.0', '2.0.0'], latest: '2.0.0'},
		typedoc: {current: '0.28.0', peers: {'0.28.0': {typescript: '<2.0.0'}}},
	});
	const {findings} = await check(multiProject(dependencies));
	expect(findings[0]).toMatchObject({package: 'typescript', status: 'update', target: '1.1.0', replacement: '^1.0.0'});
	expect(findings[0]?.reason).toContain('Blocked by typedoc@0.28.0 requires typescript <2.0.0. Selected 1.1.0 instead.');
});

test('keeps a peer fallback manual when the package is declared in multiple sections', async () => {
	const dependencies = {typescript: '^1.0.0', typedoc: '^0.28.0'};
	mockRegistry(dependencies, {
		typescript: {current: '1.0.0', versions: ['1.0.0', '1.1.0', '2.0.0'], latest: '2.0.0'},
		typedoc: {current: '0.28.0', peers: {'0.28.0': {typescript: '<2.0.0'}}},
	});
	const item = multiProject(dependencies);
	const report = await check({...item, manifest: {...item.manifest, devDependencies: {typescript: '^1.0.0'}}});
	expect(report.findings[0]).toMatchObject({package: 'typescript', status: 'manual', target: '1.1.0'});
	expect(report.findings[0]?.reason).toContain('Selected 1.1.0 instead.');
});

test('applies a peer fallback without verification when verification is not required', async () => {
	const dependencies = {typescript: '^1.0.0', typedoc: '^0.28.0'};
	mockRegistry(dependencies, {
		typescript: {current: '1.0.0', versions: ['1.0.0', '1.1.0', '2.0.0'], latest: '2.0.0'},
		typedoc: {current: '0.28.0', peers: {'0.28.0': {typescript: '<2.0.0'}}},
	});
	const item = {...multiProject(dependencies), scope: {...SCOPE, verify: undefined}};
	const report = await scan({projects: [item], unsupported: [], problems: []}, undefined, CONFIG, SIGNAL, {requireVerification: false});
	expect(report.findings[0]).toMatchObject({package: 'typescript', status: 'update', target: '1.1.0'});
});

test('blocks a prerelease target that conflicts with an installed peer and records the candidate', async () => {
	const dependencies = {typescript: '^1.0.0', typedoc: '^0.28.0'};
	mockRegistry(dependencies, {
		typescript: {current: '1.0.0', versions: ['1.0.0', '2.0.0-beta.1'], latest: '2.0.0-beta.1'},
		typedoc: {current: '0.28.0', peers: {'0.28.0': {typescript: '<2.0.0-beta.1'}}},
	});
	const {findings} = await check(multiProject(dependencies));
	expect(findings[0]).toMatchObject({
		package: 'typescript',
		status: 'blocked',
		target: '2.0.0-beta.1',
		reason: 'Blocked by typedoc@0.28.0 requires typescript <2.0.0-beta.1.',
	});
});

test('suggests a coordinated update when both direct dependencies can move together', async () => {
	const dependencies = {typescript: '^1.0.0', typedoc: '^1.0.0'};
	mockRegistry(dependencies, {
		typescript: {current: '1.0.0', versions: ['1.0.0', '1.1.0'], latest: '1.1.0', peers: {'1.1.0': {typescript: '^1.0.0'}}},
		typedoc: {
			current: '1.0.0',
			versions: ['1.0.0', '1.1.0'],
			latest: '1.1.0',
			peers: {'1.0.0': {typescript: '<1.1.0'}, '1.1.0': {typescript: '>=1.0.0'}},
		},
	});
	const {findings} = await check(multiProject(dependencies));
	expect(findings.find(({package: name}) => name === 'typescript')).toMatchObject({
		status: 'blocked',
		peerBlockers: [{package: 'typedoc', resolution: 'Update typedoc to 1.1.0 in the same change.'}],
	});
	expect(findings.find(({package: name}) => name === 'typedoc')).toMatchObject({status: 'update', target: '1.1.0'});
});

test('does not suggest a coordinated update when the other target still conflicts', async () => {
	const dependencies = {typescript: '^1.0.0', typedoc: '^1.0.0', eslint: '^1.0.0'};
	mockRegistry(dependencies, {
		typescript: {current: '1.0.0', versions: ['1.0.0', '1.1.0'], latest: '1.1.0'},
		typedoc: {
			current: '1.0.0',
			versions: ['1.0.0', '1.1.0'],
			latest: '1.1.0',
			peers: {'1.0.0': {typescript: '<1.1.0'}, '1.1.0': {typescript: '<1.1.0'}},
		},
		eslint: {current: '1.0.0', peers: {'1.0.0': {typedoc: '>=1.1.0'}}},
	});
	const {findings} = await check(multiProject(dependencies));
	expect(findings.find(({package: name}) => name === 'typescript')).toMatchObject({status: 'blocked'});
	expect(findings.find(({package: name}) => name === 'typescript')?.peerBlockers?.[0]?.resolution).toBeUndefined();
});

test('reports a problem and keeps the update manual when peer metadata cannot be read', async () => {
	const dependencies = {typescript: '^1.0.0', typedoc: '^0.28.0'};
	mockRegistry(
		dependencies,
		{
			typescript: {current: '1.0.0', versions: ['1.0.0', '1.1.0'], latest: '1.1.0'},
			typedoc: {current: '0.28.0', peers: {'0.28.0': {typescript: '<1.1.0'}}},
		},
		{failPeerFor: 'typedoc'},
	);
	const {findings, problems} = await check(multiProject(dependencies));
	expect(findings[0]).toMatchObject({
		package: 'typescript',
		status: 'manual',
		reason: 'Peer dependency compatibility could not be determined.',
	});
	expect(problems[0]?.message).toContain('Peer dependency check failed: peer registry failure');
});

test('peer ranges are read as an object for pnpm and empty responses are accepted', async () => {
	const scope: Scope = {...SCOPE, manager: 'pnpm', lockfile: 'pnpm-lock.yaml'};
	const dependencies: Readonly<Record<string, string>> = {typescript: '^1.0.0', typedoc: '^0.28.0'};
	const packages: Readonly<Record<string, PackageFixture>> = {
		typescript: {current: '1.0.0', versions: ['1.0.0', '1.1.0'], latest: '1.1.0'},
		typedoc: {current: '0.28.0', peers: {'0.28.0': {typescript: '<1.1.0'}}},
	};
	vi.mocked(readLock).mockResolvedValue((_member, _section, name) => {
		const item = packages[name];
		return item ? {specifier: dependencies[name] ?? '', version: item.current} : undefined;
	});
	vi.mocked(runCommand).mockImplementation((args) => {
		if (args[1] === 'config') {
			return Promise.resolve('null');
		}
		if (args[1] === '--version') {
			return Promise.resolve('10.0.0');
		}
		const spec = args[2] ?? '';
		if (spec.endsWith('@latest')) {
			const name = spec.slice(0, -'@latest'.length);
			const item = packages[name];
			if (!item) {
				return Promise.reject(new Error(`Unknown package: ${name}`));
			}
			const versions = item.versions ?? [item.current];
			return Promise.resolve(JSON.stringify({versions, 'dist-tags': {latest: item.latest ?? versions.at(-1) ?? item.current}}));
		}
		const separator = spec.lastIndexOf('@');
		const name = spec.slice(0, separator);
		const version = spec.slice(separator + 1);
		return Promise.resolve(name === 'typescript' ? '' : JSON.stringify(packages[name]?.peers?.[version] ?? {}));
	});
	const {findings} = await check({...multiProject(dependencies), scope});
	expect(findings[0]).toMatchObject({status: 'blocked', peerBlockers: [{package: 'typedoc', source: 'installed'}]});
});

test('workspace peer providers are considered only when they resolve to one version', async () => {
	const rootScope: Scope = {...SCOPE, directory: '/repo', path: '.', workspace: true};
	const memberScope = rootScope;
	const root: Project = {
		directory: '/repo',
		path: '.',
		scope: rootScope,
		manifest: {dependencies: {typedoc: '^0.28.0'}, devDependencies: {}, optionalDependencies: {}, peerDependencies: {}},
	};
	const member: Project = {
		directory: '/repo/packages/app',
		path: 'packages/app',
		scope: memberScope,
		manifest: {dependencies: {typescript: '^1.0.0'}, devDependencies: {}, optionalDependencies: {}, peerDependencies: {}},
	};
	const dependencies = {typescript: '^1.0.0', typedoc: '^0.28.0'};
	mockRegistry(dependencies, {
		typescript: {current: '1.0.0', versions: ['1.0.0', '1.1.0'], latest: '1.1.0'},
		typedoc: {current: '0.28.0', peers: {'0.28.0': {typescript: '<1.1.0'}}},
	});
	const report = await scan({projects: [root, member], unsupported: [], problems: []}, undefined, CONFIG, SIGNAL);
	expect(report.findings.find(({package: name}) => name === 'typescript')).toMatchObject({status: 'blocked'});
});
