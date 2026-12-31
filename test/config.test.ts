import {mkdir, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';

import {expect, test} from 'vitest';

import {mergeConfig, parseDefer, readConfig, readRepositoryConfig} from '../src/config.js';
import {checkoutDirectory, readFleetConfig, repositoryConfiguration, scanConfigFor, selectedByFleetConfig} from '../src/fleetConfig.js';

import {temporary} from './temporary.js';

test('deferrals preserve scoped names and reject malformed ranges', () => {
	expect(parseDefer('@scope/name')).toMatchObject({package: '@scope/name', to: '*'});
	expect(parseDefer('@scope/name@^2')).toMatchObject({package: '@scope/name', to: '^2'});
	expect(() => parseDefer('lib@bad-range')).toThrow('Invalid --defer value');
});

test('explicit configuration errors identify the missing file or invalid rule', async (context) => {
	const root = await temporary(context);
	const path = join(root, 'custom.json');
	await expect(readConfig(root, path)).rejects.toMatchObject({code: 'ENOENT'});
	await writeFile(path, JSON.stringify({defer: [{package: 'lib', to: 'invalid', reason: 'review'}]}));
	await expect(readConfig(root, path)).rejects.toThrow(/custom\.json.*Expected a semantic version/s);
});

test('repository exclusions take precedence and scoped scan options preserve shared rules', async (context) => {
	const root = await temporary(context);
	const common = {package: 'lib', to: '2', reason: 'review'};
	const scoped = {package: 'dev', to: '3', reason: 'compatibility'};
	await writeFile(
		join(root, 'dependency-maintainer.fleet.json'),
		JSON.stringify({
			scan: {verify: ['npm', 'test'], exclude: ['examples'], defer: [common]},
			repositories: {
				include: ['app-*'],
				exclude: ['*-old'],
				scanOverrides: {'app-web': {verify: ['pnpm', 'test'], defer: [scoped]}},
			},
		}),
	);
	const config = await readFleetConfig(root, undefined);
	expect(config.concurrency).toBe(4);
	expect(config.discoveryRoots).toEqual(['~']);
	expect(config.scan.discovery).toEqual({mode: 'auto', respectGitignore: true, includeNestedRepositories: false});
	expect(selectedByFleetConfig('app-web', config.repositories)).toBe(true);
	expect(selectedByFleetConfig('app-old', config.repositories)).toBe(false);
	expect(selectedByFleetConfig('other', config.repositories)).toBe(false);
	expect(scanConfigFor(config, 'app-web')).toMatchObject({verify: ['pnpm', 'test'], defer: [common, scoped], exclude: ['examples']});
	expect(scanConfigFor(config, 'app-api')).toMatchObject({verify: ['npm', 'test'], defer: [common]});
});

test('repository discovery overrides replace the shared discovery settings', async (context) => {
	const root = await temporary(context);
	await writeFile(
		join(root, 'dependency-maintainer.fleet.json'),
		JSON.stringify({
			scan: {discovery: {mode: 'auto', respectGitignore: true, includeNestedRepositories: false}},
			repositories: {
				scanOverrides: {workspace: {discovery: {mode: 'workspace', respectGitignore: false, includeNestedRepositories: true}}},
			},
		}),
	);
	const config = await readFleetConfig(root, undefined);
	expect(scanConfigFor(config, 'workspace').discovery).toEqual({
		mode: 'workspace',
		respectGitignore: false,
		includeNestedRepositories: true,
	});
	expect(scanConfigFor(config, 'ordinary').discovery).toEqual({mode: 'auto', respectGitignore: true, includeNestedRepositories: false});
});

test('repository configuration remains partial and merges between fleet defaults and explicit overrides', async (context) => {
	const root = await temporary(context);
	const repository = join(root, 'repository');
	await mkdir(repository);
	await writeFile(
		join(root, 'dependency-maintainer.fleet.json'),
		JSON.stringify({
			scan: {
				exclude: ['global-fixtures'],
				verify: ['npm', 'test'],
				defer: [{package: 'base', to: '2', reason: 'Base rule.'}],
				acknowledge: [{package: 'global-ack', declared: 'https://example.test/global.tgz', reason: 'Global acknowledgement.'}],
			},
			repositories: {
				trustRepositoryConfig: true,
				scanOverrides: {
					'app-web': {
						exclude: ['override-fixtures'],
						verify: ['pnpm', 'override'],
						defer: [{package: 'override', to: '3', reason: 'Override rule.'}],
						acknowledge: [{package: 'override-ack', declared: 'https://example.test/override.tgz', reason: 'Override acknowledgement.'}],
					},
				},
			},
		}),
	);
	await writeFile(
		join(repository, 'dependency-maintainer.config.json'),
		JSON.stringify({
			description: 'Repository with integration fixtures.',
			exclude: ['repository-fixtures'],
			discovery: {mode: 'workspace'},
			verify: ['pnpm', 'repository'],
			verifyByProject: {'apps/web': ['pnpm', 'web']},
			defer: [{package: 'local', to: '4', reason: 'Local rule.'}],
			acknowledge: [{package: 'local-ack', declared: 'https://example.test/local.tgz', reason: 'Local acknowledgement.'}],
		}),
	);
	const fleet = await readFleetConfig(root, undefined);
	const local = await readRepositoryConfig(repository);
	expect(local?.discovery).toEqual({mode: 'workspace', respectGitignore: true, includeNestedRepositories: false});
	expect(local?.exclude).toEqual(['repository-fixtures']);
	expect(local?.description).toBe('Repository with integration fixtures.');
	const effective = scanConfigFor(fleet, 'app-web', local);
	expect(effective.exclude).toEqual(['global-fixtures', 'repository-fixtures', 'override-fixtures']);
	expect(effective.discovery.mode).toBe('workspace');
	expect(effective.verify).toEqual(['pnpm', 'override']);
	expect(effective.verifyByProject).toEqual({'apps/web': ['pnpm', 'web']});
	expect(effective.defer.map((rule) => rule.package)).toEqual(['base', 'local', 'override']);
	expect(effective.acknowledge.map((rule) => rule.package)).toEqual(['global-ack', 'local-ack', 'override-ack']);

	const untrusted = {...fleet, repositories: {...fleet.repositories, trustRepositoryConfig: false}};
	const ignored = scanConfigFor(untrusted, 'app-api', local);
	expect(ignored.verify).toEqual(['npm', 'test']);
	expect(ignored.verifyByProject).toEqual({});
	expect(ignored.acknowledge.map((rule) => rule.package)).toEqual(['global-ack', 'local-ack']);
	const summary = repositoryConfiguration(untrusted, 'app-api', local);
	expect(summary).toMatchObject({
		localConfig: 'dependency-maintainer.config.json',
		description: 'Repository with integration fixtures.',
		verifyIgnored: true,
		verify: {command: ['npm', 'test'], origin: 'global'},
		discovery: {origin: 'repository'},
	});
	expect(summary.excludes).toEqual([
		{pattern: 'global-fixtures', origin: 'global'},
		{pattern: 'repository-fixtures', origin: 'repository'},
	]);
	expect(summary.defers.map((entry) => ({package: entry.rule.package, origin: entry.origin}))).toEqual([
		{package: 'base', origin: 'global'},
		{package: 'local', origin: 'repository'},
	]);
	expect(summary.acknowledgements.map((entry) => ({package: entry.rule.package, origin: entry.origin}))).toEqual([
		{package: 'global-ack', origin: 'global'},
		{package: 'local-ack', origin: 'repository'},
	]);
	expect(summary.verifyByProject).toEqual([]);
	const trustedSummary = repositoryConfiguration(fleet, 'app-web', local);
	expect(trustedSummary).toMatchObject({
		verify: {command: ['pnpm', 'override'], origin: 'fleet-override'},
		discovery: {origin: 'repository'},
		verifyIgnored: false,
	});
	expect(trustedSummary.excludes).toContainEqual({pattern: 'override-fixtures', origin: 'fleet-override'});
	expect(trustedSummary.acknowledgements.map((entry) => ({package: entry.rule.package, origin: entry.origin}))).toEqual([
		{package: 'global-ack', origin: 'global'},
		{package: 'local-ack', origin: 'repository'},
		{package: 'override-ack', origin: 'fleet-override'},
	]);
	expect(trustedSummary.verifyByProject).toEqual([{project: 'apps/web', command: ['pnpm', 'web'], origin: 'repository'}]);
	const untrustedByProject = repositoryConfiguration(untrusted, 'app-api', {verifyByProject: {'apps/api': ['pnpm', 'api']}});
	expect(untrustedByProject.verifyIgnored).toBe(true);
	expect(untrustedByProject.verifyByProject).toEqual([]);
	const minimal = repositoryConfiguration(untrusted, 'app-api', {skip: {reason: 'Fixture only.'}});
	expect(minimal).toMatchObject({
		description: null,
		localConfig: 'dependency-maintainer.config.json',
		skip: {reason: 'Fixture only.', origin: 'repository'},
	});
	const baseWithSkip = mergeConfig({...fleet.scan, skip: {reason: 'Fleet default.'}}, {});
	expect(baseWithSkip.skip).toEqual({reason: 'Fleet default.'});
	const overridden = repositoryConfiguration(
		{
			...fleet,
			repositories: {
				...fleet.repositories,
				scanOverrides: {
					app: {discovery: {mode: 'recursive', respectGitignore: false, includeNestedRepositories: false}, verify: ['npm', 'custom']},
				},
			},
		},
		'app',
		null,
	);
	expect(overridden.discovery.origin).toBe('fleet-override');
	expect(overridden.verify.origin).toBe('fleet-override');
});

test('repository and fleet skip declarations require a reason', async (context) => {
	const root = await temporary(context);
	const repository = join(root, 'repository');
	await mkdir(repository);
	await writeFile(join(repository, 'dependency-maintainer.config.json'), JSON.stringify({skip: {reason: '  '}}));
	await expect(readRepositoryConfig(repository)).rejects.toThrow(/Invalid configuration.*reason|Invalid configuration.*Too small/s);
	await writeFile(join(repository, 'dependency-maintainer.config.json'), JSON.stringify({skip: {reason: 'Fixtures only.'}}));
	expect((await readRepositoryConfig(repository))?.skip).toEqual({reason: 'Fixtures only.'});

	await writeFile(
		join(root, 'dependency-maintainer.fleet.json'),
		JSON.stringify({repositories: {skip: {'sample-repo': {reason: 'Archived experiment.'}}}}),
	);
	const fleet = await readFleetConfig(root, undefined);
	expect(fleet.repositories.skip['sample-repo']?.reason).toBe('Archived experiment.');
	const summary = repositoryConfiguration(fleet, 'sample-repo', null, {
		skip: {reason: 'Archived experiment.', origin: 'global'},
	});
	expect(summary.skip).toEqual({reason: 'Archived experiment.', origin: 'global'});
});

test('fleet configuration accepts explicit discovery roots and can disable discovery', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, 'dependency-maintainer.fleet.json'), JSON.stringify({discoveryRoots: ['~/projects', '../shared', 'local']}));
	expect((await readFleetConfig(root, undefined)).discoveryRoots).toEqual(['~/projects', '../shared', 'local']);
	await writeFile(join(root, 'dependency-maintainer.fleet.json'), JSON.stringify({discoveryRoots: []}));
	expect((await readFleetConfig(root, undefined)).discoveryRoots).toEqual([]);
});

test('checkout directories expand home only for a leading tilde component', () => {
	expect(checkoutDirectory('/workspace', '~')).toBe(homedir());
	expect(checkoutDirectory('/workspace', '~/cache')).toBe(join(homedir(), 'cache'));
	expect(checkoutDirectory('/workspace', '~cache')).toBe('/workspace/~cache');
});
