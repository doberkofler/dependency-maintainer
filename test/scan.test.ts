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
	return scan({projects: [item], problems: []}, undefined, CONFIG, SIGNAL);
}

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(readLock).mockResolvedValue(() => ({specifier: '1.0.0', version: '1.0.0'}));
	vi.mocked(runCommand).mockResolvedValue(JSON.stringify({versions: ['1.1.0'], 'dist-tags': {latest: '1.1.0'}}));
});

test.each([
	{current: '0.2.1', latest: '0.2.2', declared: '~0.2.1', replacement: '~0.2.1'},
	{current: '0.2.1', latest: '0.3.0', declared: '^0.2.1'},
	{current: '0.0.1', latest: '0.0.2', declared: '0.0.1'},
	{current: '1.0.0', latest: '2.0.0', declared: '^1.0.0'},
	{current: '1.0.0', latest: '1.1.0-beta.1', declared: '1.0.0'},
	{current: '1.0.0-beta.1', latest: '1.0.0', declared: '1.0.0-beta.1'},
	{current: '1.0.0', latest: '1.1.0', declared: '>=1.0.0 <1.1.0'},
	{current: '1.0.0', latest: '1.1.0', declared: '~1.0.0', replacement: '~1.1.0'},
])(
	'$declared locked at $current with latest $latest respects compatibility and declaration syntax',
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

test('invalid lock entries, local links and peer ranges never cause registry requests', async () => {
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
	expect(findings.map((itemFinding) => itemFinding.package)).toEqual(['alias', 'linked', 'peer']);
	expect(findings.every(({status}) => status === 'unsupported')).toBe(true);
	expect(problems.map(({message}) => message)).toEqual([
		expect.stringContaining('missing: No matching'),
		expect.stringContaining('stale: Locked version'),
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
