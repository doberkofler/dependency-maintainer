import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';

import {minimatch} from 'minimatch';
import {z} from 'zod';

import {configSchema, errorMessage, isMissing} from './config.js';

const fleetSchema = z.strictObject({
	owner: z.string().min(1),
	repositories: z
		.strictObject({
			include: z.array(z.string().min(1)).default(['*']),
			exclude: z.array(z.string().min(1)).default([]),
			forks: z.boolean().default(false),
			archived: z.boolean().default(false),
			disabled: z.boolean().default(false),
		})
		.prefault({}),
	checkout: z.string().min(1).default('.dependency-maintainer/checkouts'),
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

export function selectedByFleetConfig(name: string, config: FleetConfig['repositories']): boolean {
	return (
		config.include.some((pattern) => minimatch(name, pattern, {dot: true, nonegate: true, nocomment: true})) &&
		!config.exclude.some((pattern) => minimatch(name, pattern, {dot: true, nonegate: true, nocomment: true}))
	);
}

export async function readFleetConfig(root: string, explicitPath: string | undefined): Promise<FleetConfig> {
	const path = explicitPath === undefined ? resolve(root, 'dependency-maintainer.fleet.json') : resolve(explicitPath);
	let text: string;
	try {
		text = await readFile(path, 'utf8');
	} catch (error) {
		if (explicitPath === undefined && isMissing(error)) {
			throw new Error(`Fleet configuration not found: ${path}`);
		}
		throw error;
	}
	try {
		return fleetSchema.parse(JSON.parse(text));
	} catch (cause) {
		throw new Error(`Invalid fleet configuration ${path}: ${errorMessage(cause)}`, {cause});
	}
}
