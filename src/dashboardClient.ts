import {readFileSync} from 'node:fs';

/** Returns the bundled browser runtime embedded in the live console and static reports. */
export function dashboardClientScript(): string {
	const bundle = readFileSync(new URL('./dashboardClient.bundle.js', import.meta.url), 'utf8');
	if (bundle.includes('</script')) {
		throw new Error('The dashboard browser bundle must not contain a closing script tag.');
	}
	return `<script>\n${bundle}\n</script>`;
}
