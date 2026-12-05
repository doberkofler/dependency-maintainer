import {z} from 'zod';

const environmentSchema = z.object({
	GITHUB_TOKEN: z.string().min(1).optional(),
	GITHUB_API_URL: z.url().default('https://api.github.com'),
	SMTP_HOST: z.string().min(1).optional(),
	SMTP_PORT: z.coerce.number().int().positive().max(65_535).default(587),
	SMTP_SECURE: z
		.string()
		.optional()
		.transform((value) => value === 'true'),
	SMTP_USER: z.string().min(1).optional(),
	SMTP_PASS: z.string().min(1).optional(),
	SMTP_FROM: z.email().optional(),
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
