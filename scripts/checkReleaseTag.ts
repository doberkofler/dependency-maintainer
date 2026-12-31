import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

import {z} from 'zod';

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
const manifest = z
	.object({version: z.string().min(1)})
	.parse(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')));

let latestTag: string;
try {
	latestTag = execFileSync('git', ['describe', '--tags', '--match', 'v*', '--abbrev=0'], {
		cwd: repositoryRoot,
		encoding: 'utf8',
	}).trim();
} catch (cause) {
	throw new Error('Unable to determine the latest release tag. Fetch tags and try again.', {cause});
}

const packageTag = `v${manifest.version}`;
if (latestTag !== packageTag) {
	throw new Error(
		`package.json version ${manifest.version} does not match latest release tag ${latestTag}. Releases are managed by release-it; revert manual version changes.`,
	);
}

console.log(`package.json version ${manifest.version} matches latest release tag ${latestTag}.`);
