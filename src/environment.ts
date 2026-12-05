import {z} from 'zod';

/** Treats an empty CI variable as unset instead of failing validation. */
function emptyAsUndefined<T extends z.ZodType>(schema: T): z.ZodType<z.output<T> | undefined> {
	return z.preprocess((value) => (value === '' ? undefined : value), schema.optional());
}

const environmentSchema = z.object({
	GITHUB_TOKEN: emptyAsUndefined(z.string().min(1)),
	GITHUB_API_URL: z.url().default('https://api.github.com'),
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
