import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';

import {isInteractive, supportsTerminalControls} from './environment.js';
import {plain} from './output.js';

/** Prevent external labels from adding terminal controls or extra rows. */
export function terminalLabel(text: string): string {
	return plain(text).replace(/\p{Cc}/gu, '�');
}

function reportLink(path: string): string {
	const label = terminalLabel(path);
	if (!supportsTerminalControls()) {
		return label;
	}
	return `\x1b]8;;${pathToFileURL(path).href}\x1b\\${label}\x1b]8;;\x1b\\`;
}

/** Announce a successfully written report. A desktop launcher failure never changes the scan result. */
export async function announceReport(path: string, open: boolean, signal: AbortSignal): Promise<void> {
	console.error(`HTML report: ${reportLink(path)}`);
	if (!open || !isInteractive()) {
		return;
	}
	signal.throwIfAborted();
	const command = process.platform === 'darwin' ? 'open' : 'xdg-open';
	const opened = await new Promise<boolean>((resolve) => {
		const child = spawn(command, [path], {signal, stdio: 'ignore'});
		child.once('error', () => resolve(false));
		child.once('close', (code) => resolve(code === 0));
	});
	signal.throwIfAborted();
	if (!opened) {
		console.error(`Warning: ${command} could not open the saved report. Open it manually using the path above.`);
	}
}
