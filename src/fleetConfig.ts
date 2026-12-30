import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';

import {minimatch} from 'minimatch';
import {z} from 'zod';

import {commandSchema, configSchema, deferSchema, errorMessage, isMissing, type Config} from './config.js';

const scanOverrideSchema = z.strictObject({
	exclude: z.array(z.string().min(1)).optional(),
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
	concurrency: z.number().int().min(1).max(8).default(2),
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
		verify: override.verify ?? config.scan.verify,
		verifyByProject: {...config.scan.verifyByProject, ...(override.verifyByProject ?? {})},
		defer: [...config.scan.defer, ...(override.defer ?? [])],
	};
}

export async function readFleetConfig(root: string, explicitPath: string | undefined): Promise<FleetConfig> {
	const path = explicitPath === undefined ? resolve(root, 'dependency-maintainer.fleet.json') : resolve(explicitPath);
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
