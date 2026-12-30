import {z} from 'zod';

import {runCommand} from './command.js';

const GITHUB_API_URL = 'https://api.github.com';

const terminal = z.object({CI: z.string().optional(), TERM: z.string().optional(), NO_COLOR: z.string().optional()}).parse(process.env);

/** Leave pipelines, redirected logs, and CI jobs free of interactive side effects. */
export function isInteractive(): boolean {
	return Boolean(process.stdout.isTTY && process.stderr.isTTY) && /^(?:false|0)?$/i.test(terminal.CI ?? '');
}

export function supportsTerminalControls(): boolean {
	return isInteractive() && terminal.TERM !== 'dumb';
}

export function useTerminalColor(): boolean {
	return supportsTerminalControls() && !terminal.NO_COLOR;
}

/** Treats an empty CI variable as unset instead of failing validation. */
function emptyAsUndefined<T extends z.ZodType>(schema: T): z.ZodType<z.output<T> | undefined> {
	return z.preprocess((value) => (value === '' ? undefined : value), schema.optional());
}

const environmentSchema = z.object({
	GITHUB_TOKEN: emptyAsUndefined(z.string().min(1)),
	GITHUB_API_URL: z.url().default(GITHUB_API_URL),
	SMTP_HOST: emptyAsUndefined(z.string().min(1)),
	SMTP_PORT: z.preprocess((value) => (value === '' ? undefined : value), z.coerce.number().int().positive().max(65_535).default(587)),
	SMTP_SECURE: z
		.string()
		.optional()
		.transform((value) => value === 'true'),
	SMTP_USER: emptyAsUndefined(z.string().min(1)),
	SMTP_PASS: emptyAsUndefined(z.string().min(1)),
	SMTP_FROM: emptyAsUndefined(z.email()),
});

export type Environment = z.output<typeof environmentSchema>;

/** Only use the saved github.com login with its own API. Never echo gh output on failure. */
export async function githubToken(source: Environment, signal: AbortSignal): Promise<string> {
	if (source.GITHUB_TOKEN !== undefined) {
		return source.GITHUB_TOKEN;
	}
	if (new URL(source.GITHUB_API_URL).origin !== GITHUB_API_URL) {
		throw new Error('Set GITHUB_TOKEN explicitly when using a custom GITHUB_API_URL.');
	}
	try {
		const output = await runCommand(['gh', 'auth', 'token', '--hostname', 'github.com'], {cwd: process.cwd(), signal});
		return z.string().trim().min(1).parse(output);
	} catch (cause) {
		signal.throwIfAborted();
		throw new Error('GitHub authentication required. Run "gh auth login --hostname github.com" or set GITHUB_TOKEN.', {cause});
	}
}

let cached: Environment | undefined;

/**
 * Returns the validated environment for this executable.
 *
 * This module is the only reader of the process environment. Application code
 * imports the parsed values instead of reading the environment source directly.
 */
export function environment(): Environment {
	if (cached === undefined) {
		const result = environmentSchema.safeParse(process.env);
		if (!result.success) {
			throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`, {cause: result.error});
		}
		cached = result.data;
	}
	return cached;
}
