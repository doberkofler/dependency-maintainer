import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';

import {validRange} from 'semver';
import {z} from 'zod';

export const commandSchema = z.tuple([z.string().min(1)]).rest(z.string());
export const deferSchema = z.strictObject({
	package: z.string().min(1),
	project: z.string().min(1).optional(),
	to: z.string().refine((value) => validRange(value) !== null, 'Expected a semantic version or range'),
	reason: z.string().min(1),
});
export const acknowledgeSchema = z.strictObject({
	package: z.string().min(1),
	declared: z.string().min(1),
	project: z.string().min(1).optional(),
	reason: z.string().trim().min(1),
});
export const discoverySchema = z.strictObject({
	mode: z.enum(['auto', 'workspace', 'recursive']).default('auto'),
	respectGitignore: z.boolean().default(true),
	includeNestedRepositories: z.boolean().default(false),
});
export const skipSchema = z.strictObject({
	reason: z.string().trim().min(1),
});
export const configSchema = z.strictObject({
	description: z.string().trim().min(1).optional(),
	skip: skipSchema.optional(),
	exclude: z.array(z.string().min(1)).default([]),
	discovery: discoverySchema.prefault({}),
	verify: commandSchema.optional(),
	verifyByProject: z.record(z.string(), commandSchema).default({}),
	defer: z.array(deferSchema).default([]),
	acknowledge: z.array(acknowledgeSchema).default([]),
});
export const repositoryConfigSchema = z.strictObject({
	description: z.string().trim().min(1).optional(),
	skip: skipSchema.optional(),
	exclude: z.array(z.string().min(1)).optional(),
	discovery: discoverySchema.optional(),
	verify: commandSchema.optional(),
	verifyByProject: z.record(z.string(), commandSchema).optional(),
	defer: z.array(deferSchema).optional(),
	acknowledge: z.array(acknowledgeSchema).optional(),
});

export type Config = z.output<typeof configSchema>;
export type RepositoryConfig = z.output<typeof repositoryConfigSchema>;
export type DeferRule = z.output<typeof deferSchema>;
export type AcknowledgeRule = z.output<typeof acknowledgeSchema>;
export type SkipConfig = z.output<typeof skipSchema>;

export const repositoryConfigFilename = 'dependency-maintainer.config.json';

/**
 * Merges a higher-precedence configuration layer onto a complete scan configuration.
 *
 * Exclusions, deferrals, and acknowledgements append so stricter layers can only widen exceptions.
 * Discovery and `verify` replace the lower layer, while `verifyByProject` merges
 * per project so one project override does not discard other configured projects.
 *
 * @param base - Complete lower-precedence scan configuration.
 * @param overlay - Partial higher-precedence configuration.
 * @returns Effective scan configuration.
 */
export function mergeConfig(base: Config, overlay: RepositoryConfig): Config {
	return {
		...(overlay.description === undefined
			? base.description === undefined
				? {}
				: {description: base.description}
			: {description: overlay.description}),
		...(overlay.skip === undefined ? (base.skip === undefined ? {} : {skip: base.skip}) : {skip: overlay.skip}),
		exclude: [...base.exclude, ...(overlay.exclude ?? [])],
		discovery: overlay.discovery ?? base.discovery,
		...(overlay.verify === undefined ? (base.verify === undefined ? {} : {verify: base.verify}) : {verify: overlay.verify}),
		verifyByProject: {...base.verifyByProject, ...(overlay.verifyByProject ?? {})},
		defer: [...base.defer, ...(overlay.defer ?? [])],
		acknowledge: [...base.acknowledge, ...(overlay.acknowledge ?? [])],
	};
}

const cliDeferReason = 'Postponed by --defer.';

/**
 * Parses a `--defer` selector into a defer rule.
 *
 * Accepts `name`, `name@range`, and scoped names such as `@scope/name@range`.
 * A selector without a range postpones every update of that package.
 *
 * @param selector - Command-line selector.
 * @returns The matching defer rule with a default reason.
 * @throws When the range is empty or not a valid SemVer range.
 */
export function parseDefer(selector: string): DeferRule {
	const separator = selector.lastIndexOf('@');
	const name = separator > 0 ? selector.slice(0, separator) : selector;
	const to = separator > 0 ? selector.slice(separator + 1) : '*';
	if (to.length === 0) {
		throw new Error(`Invalid --defer value: ${selector}. Expected <package> or <package@range>.`);
	}
	if (validRange(to) === null) {
		throw new Error(`Invalid --defer value: ${selector}. "${to}" is not a semantic version range.`);
	}
	return {package: name, to, reason: cliDeferReason};
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function isMissing(error: unknown): boolean {
	return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export async function readConfig(root: string, explicitPath: string | undefined): Promise<Config> {
	const path = explicitPath === undefined ? resolve(root, repositoryConfigFilename) : resolve(explicitPath);
	let text: string;
	try {
		text = await readFile(path, 'utf8');
	} catch (error) {
		if (explicitPath === undefined && isMissing(error)) {
			return configSchema.parse({});
		}
		throw error;
	}
	try {
		return configSchema.parse(JSON.parse(text));
	} catch (cause) {
		throw new Error(`Invalid configuration ${path}: ${errorMessage(cause)}`, {cause});
	}
}

/**
 * Reads the optional repository-local configuration file.
 *
 * @param root - Repository root directory.
 * @returns Parsed partial configuration, or null when the file is absent.
 * @throws When the file exists but cannot be read or fails validation.
 */
export async function readRepositoryConfig(root: string): Promise<RepositoryConfig | null> {
	const path = resolve(root, repositoryConfigFilename);
	let text: string;
	try {
		text = await readFile(path, 'utf8');
	} catch (error) {
		if (isMissing(error)) {
			return null;
		}
		throw error;
	}
	try {
		return repositoryConfigSchema.parse(JSON.parse(text));
	} catch (cause) {
		throw new Error(`Invalid configuration ${path}: ${errorMessage(cause)}`, {cause});
	}
}

export function parseCli(args: readonly string[]): ReturnType<typeof parseArgs<typeof cliOptions>> {
	return parseArgs({...cliOptions, args: [...args]});
}

const cliOptions = {
	allowPositionals: true,
	options: {
		root: {type: 'string'},
		config: {type: 'string'},
		owner: {type: 'string'},
		port: {type: 'string'},
		project: {type: 'string'},
		json: {type: 'boolean'},
		html: {type: 'string'},
		'no-html': {type: 'boolean'},
		open: {type: 'boolean'},
		mail: {type: 'boolean'},
		all: {type: 'boolean'},
		apply: {type: 'boolean'},
		'default-minimum-release-age': {type: 'string'},
		defer: {type: 'string', multiple: true},
		help: {type: 'boolean', short: 'h'},
		version: {type: 'boolean', short: 'v'},
	},
} as const;
