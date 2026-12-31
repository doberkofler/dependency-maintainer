import {writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';

import {expect, test} from 'vitest';

import {parseDefer, readConfig} from '../src/config.js';
import {checkoutDirectory, readFleetConfig, scanConfigFor, selectedByFleetConfig} from '../src/fleetConfig.js';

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
