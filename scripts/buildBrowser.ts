import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {rolldown} from 'rolldown';

const root = fileURLToPath(new URL('..', import.meta.url));
const outputDirectory = join(root, 'dist');
const bundle = await rolldown({
	input: join(root, 'src/browser/main.tsx'),
	platform: 'browser',
	treeshake: false,
	resolve: {extensionAlias: {'.js': ['.tsx', '.ts', '.js']}},
	transform: {define: {'process.env.NODE_ENV': JSON.stringify('production')}},
});
const generated = await bundle.generate({format: 'iife'});
await bundle.close();
const chunk = generated.output.find((item) => item.type === 'chunk');
if (!chunk) {
	throw new Error('The dashboard browser bundle did not produce a JavaScript chunk.');
}
if (chunk.code.includes('</script')) {
	throw new Error('The dashboard browser bundle must not contain a closing script tag.');
}
// Avoid literal "<script" sequences in inline strings so embedded scripts stay easy to extract.
const code = chunk.code.replaceAll('<script', '\\x3cscript');
await mkdir(outputDirectory, {recursive: true});
await writeFile(join(outputDirectory, 'dashboardClient.bundle.js'), code, 'utf8');
