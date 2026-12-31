import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';

import {minimatch} from 'minimatch';
import {z} from 'zod';

import {commandSchema, configSchema, deferSchema, discoverySchema, errorMessage, isMissing, type Config} from './config.js';

const scanOverrideSchema = z.strictObject({
	exclude: z.array(z.string().min(1)).optional(),
	discovery: discoverySchema.optional(),
	verify: commandSchema.optional(),
	verifyByProject: z.record(z.string(), commandSchema).optional(),
	defer: z.array(deferSchema).optional(),
});

const fleetSchema = z.strictObject({
	owner: z.string().trim().min(1).optional(),
	repositories: z
		.strictObject({
			include: z.array(z.string().min(1)).default(['*']),
			exclude: z.array(z.string().min(1)).default([]),
			forks: z.boolean().default(false),
			archived: z.boolean().default(false),
			disabled: z.boolean().default(false),
			scanOverrides: z.record(z.string().min(1), scanOverrideSchema).default({}),
		})
		.prefault({}),
	checkout: z.string().min(1).default('.dependency-maintainer/checkouts'),
	localPaths: z.record(z.string().min(1), z.string().min(1)).default({}),
	discoveryRoots: z.array(z.string().min(1)).default(['~']),
	concurrency: z.number().int().min(1).max(8).default(4),
	scan: configSchema.prefault({}),
	mail: z
		.strictObject({
			to: z.array(z.email()).min(1),
			from: z.email().optional(),
			subject: z.string().min(1).optional(),
		})
		.optional(),
});

export type FleetConfig = z.output<typeof fleetSchema>;

/** Expands a leading `~` and resolves the checkout cache against the fleet root. */
export function checkoutDirectory(root: string, configured: string): string {
	if (configured === '~') {
		return homedir();
	}
	if (configured.startsWith('~/')) {
		return join(homedir(), configured.slice(2));
	}
	return resolve(root, configured);
}

/** Returns the configured local working copy for a repository, when one is mapped. */
export function localRepositoryPath(root: string, config: FleetConfig, repository: string): string | null {
	const configured = config.localPaths[repository];
	return configured === undefined ? null : checkoutDirectory(root, configured);
}

export function selectedByFleetConfig(name: string, config: FleetConfig['repositories']): boolean {
	return (
		config.include.some((pattern) => minimatch(name, pattern, {dot: true, nonegate: true, nocomment: true})) &&
		!config.exclude.some((pattern) => minimatch(name, pattern, {dot: true, nonegate: true, nocomment: true}))
	);
}

/**
 * Merges the shared scan settings with a repository-specific override.
 *
 * List settings append the override values so a repository can only widen
 * exclusions and deferrals. `verify` and `verifyByProject` let the override win.
 *
 * @param config - Fleet configuration.
 * @param repository - Repository name from GitHub.
 * @returns Effective scan configuration for that repository.
 */
export function scanConfigFor(config: FleetConfig, repository: string): Config {
	const override = config.repositories.scanOverrides[repository];
	if (override === undefined) {
		return config.scan;
	}
	return {
		exclude: [...config.scan.exclude, ...(override.exclude ?? [])],
		discovery: override.discovery ?? config.scan.discovery,
		verify: override.verify ?? config.scan.verify,
		verifyByProject: {...config.scan.verifyByProject, ...(override.verifyByProject ?? {})},
		defer: [...config.scan.defer, ...(override.defer ?? [])],
	};
}

/** Returns the resolved fleet configuration path for a scan root and optional `--config` value. */
export function fleetConfigPath(root: string, explicitPath: string | undefined): string {
	return explicitPath === undefined ? resolve(root, 'dependency-maintainer.fleet.json') : resolve(explicitPath);
}

export async function readFleetConfig(root: string, explicitPath: string | undefined): Promise<FleetConfig> {
	const path = fleetConfigPath(root, explicitPath);
	let text: string;
	try {
		text = await readFile(path, 'utf8');
	} catch (error) {
		if (explicitPath === undefined && isMissing(error)) {
			return fleetSchema.parse({});
		}
		throw error;
	}
	try {
		return fleetSchema.parse(JSON.parse(text));
	} catch (cause) {
		throw new Error(`Invalid fleet configuration ${path}: ${errorMessage(cause)}`, {cause});
	}
}

async function writeFleetConfig(path: string, config: FleetConfig): Promise<FleetConfig> {
	const parsed = fleetSchema.parse(config);
	const destination = resolve(path);
	await mkdir(dirname(destination), {recursive: true});
	const temporary = join(dirname(destination), `.${basename(destination)}.${randomUUID()}.tmp`);
	try {
		await writeFile(temporary, `${JSON.stringify(parsed, null, '\t')}\n`, {mode: 0o600});
		await rename(temporary, destination);
	} finally {
		await rm(temporary, {force: true});
	}
	return parsed;
}

/** Adds or replaces a repository-specific defer rule and persists the fleet configuration. */
export async function addFleetDeferRule(
	path: string,
	config: FleetConfig,
	repository: string,
	rule: FleetConfig['scan']['defer'][number],
): Promise<FleetConfig> {
	const override = config.repositories.scanOverrides[repository];
	const defer = [
		...(override?.defer ?? []).filter((item) => item.package !== rule.package || item.project !== rule.project || item.to !== rule.to),
		rule,
	];
	return writeFleetConfig(path, {
		...config,
		repositories: {
			...config.repositories,
			scanOverrides: {
				...config.repositories.scanOverrides,
				[repository]: {...override, defer},
			},
		},
	});
}

/** Normalizes and validates a repository-relative exclusion pattern. */
export function normalizeExcludePattern(pattern: string): string {
	const normalized = pattern
		.trim()
		.replace(/^\.\/+/u, '')
		.replace(/\/+$/u, '');
	if (normalized.length === 0 || normalized === '.' || normalized.split('/').includes('..') || normalized.startsWith('/')) {
		throw new Error(`Invalid exclusion path: ${pattern}. Use a relative directory path inside the repository.`);
	}
	if (/[*?[\]{}]/u.test(normalized)) {
		throw new Error(`Invalid exclusion path: ${pattern}. Enter a relative directory path without glob characters.`);
	}
	return normalized;
}

/** Returns a copy of the fleet configuration with repository-specific exclusions added. */
export function withFleetExcludeRules(config: FleetConfig, repository: string, patterns: readonly string[]): FleetConfig {
	const normalized = [...new Set(patterns.map(normalizeExcludePattern))];
	const override = config.repositories.scanOverrides[repository];
	const exclude = [...new Set([...(override?.exclude ?? []), ...normalized])];
	return {
		...config,
		repositories: {
			...config.repositories,
			scanOverrides: {
				...config.repositories.scanOverrides,
				[repository]: {...override, exclude},
			},
		},
	};
}

/** Adds repository-specific directory exclusions and persists the fleet configuration. */
export function addFleetExcludeRules(
	path: string,
	config: FleetConfig,
	repository: string,
	patterns: readonly string[],
): Promise<FleetConfig> {
	return writeFleetConfig(path, withFleetExcludeRules(config, repository, patterns));
}

/** Adds or replaces a repository-specific directory exclusion and persists the fleet configuration. */
export function addFleetExcludeRule(path: string, config: FleetConfig, repository: string, pattern: string): Promise<FleetConfig> {
	return addFleetExcludeRules(path, config, repository, [pattern]);
}

/** Replaces one repository-specific directory exclusion and persists the fleet configuration. */
export function replaceFleetExcludeRule(
	path: string,
	config: FleetConfig,
	repository: string,
	previousPattern: string,
	pattern: string,
): Promise<FleetConfig> {
	const previous = normalizeExcludePattern(previousPattern);
	const replacement = normalizeExcludePattern(pattern);
	const override = config.repositories.scanOverrides[repository];
	const current = override?.exclude ?? [];
	if (!current.includes(previous)) {
		throw new Error(`Unknown exclusion rule ${previous} for ${repository}.`);
	}
	const exclude = [...new Set(current.map((item) => (item === previous ? replacement : item)))];
	return writeFleetConfig(path, {
		...config,
		repositories: {
			...config.repositories,
			scanOverrides: {
				...config.repositories.scanOverrides,
				[repository]: {...override, exclude},
			},
		},
	});
}

/** Removes one repository-specific directory exclusion and persists the fleet configuration. */
export function removeFleetExcludeRule(path: string, config: FleetConfig, repository: string, pattern: string): Promise<FleetConfig> {
	const normalized = normalizeExcludePattern(pattern);
	const override = config.repositories.scanOverrides[repository];
	const current = override?.exclude ?? [];
	if (!override || !current.includes(normalized)) {
		throw new Error(`Unknown exclusion rule ${normalized} for ${repository}.`);
	}
	const exclude = current.filter((item) => item !== normalized);
	const scanOverrides = {...config.repositories.scanOverrides};
	if (exclude.length === 0 && Object.keys(override).every((key) => key === 'exclude')) {
		delete scanOverrides[repository];
	} else {
		scanOverrides[repository] = {...override, exclude};
	}
	return writeFleetConfig(path, {...config, repositories: {...config.repositories, scanOverrides}});
}

/** Removes a repository-specific defer rule by index and persists the fleet configuration. */
export async function removeFleetDeferRule(path: string, config: FleetConfig, repository: string, index: number): Promise<FleetConfig> {
	const override = config.repositories.scanOverrides[repository];
	const rules = override?.defer ?? [];
	if (!override || index < 0 || index >= rules.length) {
		throw new Error(`Unknown defer rule ${index} for ${repository}.`);
	}
	const defer = rules.filter((_, position) => position !== index);
	const scanOverrides = {...config.repositories.scanOverrides};
	if (defer.length === 0 && Object.keys(override).every((key) => key === 'defer')) {
		delete scanOverrides[repository];
	} else {
		scanOverrides[repository] = {...override, defer};
	}
	return writeFleetConfig(path, {...config, repositories: {...config.repositories, scanOverrides}});
}
