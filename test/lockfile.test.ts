import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

import {expect, test} from 'vitest';

import {parseLock, readLock} from '../src/lockfile.js';
import {type Scope} from '../src/project.js';

import {temporary} from './temporary.js';

const NPM = {directory: '.', path: '.', workspace: true, manager: 'npm', lockfile: 'package-lock.json', verify: undefined} satisfies Scope;

test.each([2, 3])('npm v%i resolves the nearest installed version and distinguishes links from missing packages', (lockfileVersion) => {
	const lock = parseLock(
		NPM,
		JSON.stringify({
			lockfileVersion,
			packages: {
				'apps/web': {dependencies: {local: '*', nested: '^2', hoisted: '^1', absent: '*', invalid: '*'}},
				'apps/web/node_modules/local': {link: true},
				'apps/web/node_modules/nested': {version: '2.1.0'},
				'node_modules/nested': {version: '1.0.0'},
				'node_modules/hoisted': {version: '1.2.0'},
				'node_modules/invalid': {version: 'unknown'},
			},
		}),
	);
	const lookup = (name: string) => lock('apps/web', 'dependencies', name);
	expect(lookup('nested')).toEqual({specifier: '^2', version: '2.1.0'});
	expect(lookup('hoisted')).toEqual({specifier: '^1', version: '1.2.0'});
	expect(lookup('local')).toEqual({specifier: '*', version: null});
	expect(lookup('absent')).toBeUndefined();
	expect(lookup('invalid')).toBeUndefined();
	expect(lock('missing', 'devDependencies', 'hoisted')).toBeUndefined();
});

test('pnpm reads peer-qualified versions and preserves local links', () => {
	const lock = parseLock(
		{...NPM, manager: 'pnpm', lockfile: 'pnpm-lock.yaml'},
		JSON.stringify({
			lockfileVersion: '9.0',
			importers: {
				'.': {
					devDependencies: {
						lib: {specifier: '^1', version: '1.2.3(peer@4.0.0)'},
						file: {specifier: '*', version: 'file:../file'},
						link: {specifier: '*', version: 'link:../link'},
						bad: {specifier: '*', version: 'invalid'},
					},
				},
			},
		}),
	);
	expect(lock('.', 'devDependencies', 'lib')).toEqual({specifier: '^1', version: '1.2.3'});
	expect(lock('.', 'devDependencies', 'file')?.version).toBeNull();
	expect(lock('.', 'devDependencies', 'link')?.version).toBeNull();
	expect(lock('.', 'devDependencies', 'bad')).toBeUndefined();
	expect(lock('missing', 'devDependencies', 'lib')).toBeUndefined();
});

test('pnpm reads the final document of a multi-document lockfile', () => {
	const lock = parseLock(
		{...NPM, manager: 'pnpm', lockfile: 'pnpm-lock.yaml'},
		[
			'---',
			"lockfileVersion: '9.0'",
			'importers:',
			'  .:',
			'    dependencies:',
			'      root:',
			'        specifier: ^1',
			'        version: 9.9.9',
			'---',
			"lockfileVersion: '9.0'",
			'importers:',
			'  .:',
			'    dependencies:',
			'      root:',
			'        specifier: ^1',
			'        version: 1.2.3',
			'  packages/app:',
			'    devDependencies:',
			'      app:',
			'        specifier: ^2',
			'        version: 2.3.4',
		].join('\n'),
	);
	expect(lock('.', 'dependencies', 'root')).toEqual({specifier: '^1', version: '1.2.3'});
	expect(lock('packages/app', 'devDependencies', 'app')).toEqual({specifier: '^2', version: '2.3.4'});
});

test('pnpm rejects malformed documents in a multi-document lockfile', () => {
	const text = ['---', 'importers: [', '---', "lockfileVersion: '9.0'", 'importers: {}'].join('\n');
	expect(() => parseLock({...NPM, manager: 'pnpm', lockfile: 'pnpm-lock.yaml'}, text)).toThrow('Flow sequence');
});

test('a malformed lockfile retains the source error and identifies the file', async (context) => {
	const root = await temporary(context);
	await writeFile(join(root, NPM.lockfile), '{');
	const result = readLock(NPM, root);
	await expect(result).rejects.toThrow('Invalid package-lock.json');
	await expect(result).rejects.toHaveProperty('cause.name', 'SyntaxError');
});
