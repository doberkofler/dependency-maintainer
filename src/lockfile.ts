import {readFile} from 'node:fs/promises';
import {join, posix} from 'node:path';

import {valid} from 'semver';
import {parseAllDocuments} from 'yaml';
import {z} from 'zod';

import {errorMessage} from './config.js';
import {type Scope, type Section} from './project.js';

const npmEntry = z.object({
	version: z.string().optional(),
	link: z.boolean().optional(),
});
const npmLock = z.object({
	lockfileVersion: z.union([z.literal(2), z.literal(3)]),
	packages: z.record(z.string(), z.unknown()),
});
const npmGroup = z.record(z.string(), z.string());
const pnpmLock = z.object({
	lockfileVersion: z.union([z.literal('9.0'), z.literal(9)]),
	importers: z.record(z.string(), z.record(z.string(), z.unknown())),
});
const pnpmDependency = z.object({specifier: z.string(), version: z.string()});
const pnpmGroup = z.record(z.string(), pnpmDependency);

export type LockedVersion = {readonly specifier: string; readonly version: string | null};
export type Lock = (member: string, section: Section, name: string) => LockedVersion | undefined;

function npmReader(text: string): Lock {
	const {packages} = npmLock.parse(JSON.parse(text));
	return (member, section, name) => {
		const importer = packages[member === '.' ? '' : member];
		const groups = z.record(z.string(), z.unknown()).parse(importer ?? {});
		const specifier = npmGroup.parse(groups[section] ?? {})[name];
		if (typeof specifier !== 'string') {
			return undefined;
		}
		let directory = member;
		for (;;) {
			const key = posix.join(directory, 'node_modules', name);
			if (Object.hasOwn(packages, key)) {
				const entry = npmEntry.parse(packages[key]);
				if (entry.link) {
					return {specifier, version: null};
				}
				const version = valid(entry.version);
				return version ? {specifier, version} : undefined;
			}
			if (directory === '.') {
				return undefined;
			}
			directory = posix.dirname(directory);
		}
	};
}

function pnpmLockfile(text: string): unknown {
	const documents = parseAllDocuments(text);
	for (const document of documents) {
		const [error] = document.errors;
		if (error) {
			throw error;
		}
	}
	// pnpm 11+ can write a leading boot document before the project lockfile.
	return documents.at(-1)?.toJS();
}

function pnpmReader(text: string): Lock {
	const {importers} = pnpmLock.parse(pnpmLockfile(text));
	return (member, section, name) => {
		const dependency = pnpmGroup.parse(importers[member]?.[section] ?? {})[name];
		if (!dependency || typeof dependency !== 'object') {
			return undefined;
		}
		if (dependency.version.startsWith('link:') || dependency.version.startsWith('file:')) {
			return {specifier: dependency.specifier, version: null};
		}
		const version = valid(dependency.version.split('(')[0]);
		return version ? {specifier: dependency.specifier, version} : undefined;
	};
}

export function parseLock(scope: Scope, text: string): Lock {
	return scope.manager === 'pnpm' ? pnpmReader(text) : npmReader(text);
}

export async function readLock(scope: Scope, directory: string = scope.directory): Promise<Lock> {
	if (!scope.lockfile) {
		throw new Error('No supported lockfile. Generate one with your package manager and retry.');
	}
	const name = scope.lockfile;
	try {
		return parseLock(scope, await readFile(join(directory, name), 'utf8'));
	} catch (cause) {
		throw new Error(`Invalid ${name}: ${errorMessage(cause)}`, {cause});
	}
}
