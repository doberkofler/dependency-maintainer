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

async function launch(target: string, signal: AbortSignal): Promise<boolean> {
	signal.throwIfAborted();
	const command = process.platform === 'darwin' ? 'open' : 'xdg-open';
	return new Promise<boolean>((resolve) => {
		const child = spawn(command, [target], {signal, stdio: 'ignore'});
		child.once('error', () => resolve(false));
		child.once('close', (code) => resolve(code === 0));
	});
}

/** Announce a successfully written report. A desktop launcher failure never changes the scan result. */
export async function announceReport(path: string, open: boolean, signal: AbortSignal): Promise<void> {
	console.error(`HTML report: ${reportLink(path)}`);
	if (!open || !isInteractive()) {
		return;
	}
	const opened = await launch(path, signal);
	signal.throwIfAborted();
	if (!opened) {
		console.error('Warning: open could not open the saved report. Open it manually using the path above.');
	}
}

/** Opens a local dashboard URL when interactive; launcher failures only warn. */
export async function openBrowserUrl(url: string, open: boolean, signal: AbortSignal): Promise<void> {
	if (!open || !isInteractive()) {
		return;
	}
	const opened = await launch(url, signal);
	signal.throwIfAborted();
	if (!opened) {
		console.error(`Warning: could not open the dashboard URL. Open ${url} manually.`);
	}
}
