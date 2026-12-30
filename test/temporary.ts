import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {type TestContext} from 'vitest';

/** Match the CLI's canonical checkout paths, including on macOS where /var is a symlink. */
export async function temporary(context: TestContext): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), 'dependency-maintainer-test-'));
	context.onTestFinished(() => rm(root, {force: true, recursive: true}));
	return realpath(root);
}
