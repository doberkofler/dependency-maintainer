import {spawn} from 'node:child_process';

import {errorMessage} from './config.js';

const OUTPUT_LIMIT = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;
const FAILURE_OUTPUT_PER_STREAM = 4000;

function outputTail(text: string): string {
	return text.length > FAILURE_OUTPUT_PER_STREAM ? `…${text.slice(-FAILURE_OUTPUT_PER_STREAM)}` : text;
}

export async function runCommand(
	[command, ...args]: readonly [string, ...string[]],
	options: {readonly cwd: string; readonly signal: AbortSignal; readonly timeoutMs?: number},
): Promise<string> {
	const {cwd, signal, timeoutMs = DEFAULT_TIMEOUT_MS} = options;
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe']});
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let totalBytes = 0;
		let failure: Error | undefined;

		function stop(error: Error): void {
			failure ??= error;
			if (child.pid !== undefined) {
				try {
					process.kill(-child.pid, 'SIGKILL');
				} catch {
					child.kill('SIGKILL');
				}
			}
		}

		function collect(chunk: Buffer, output: Buffer[]): void {
			totalBytes += chunk.length;
			if (totalBytes > OUTPUT_LIMIT) {
				stop(new Error(`${command} exceeded the output limit.`));
				return;
			}
			output.push(chunk);
		}

		const abort = (): void => {
			stop(new Error('Interrupted.'));
		};
		const timeout = setTimeout(() => {
			stop(new Error(`${command} timed out after ${timeoutMs / 1_000}s.`));
		}, timeoutMs);

		child.stdout.on('data', (chunk: Buffer) => {
			collect(chunk, stdout);
		});
		child.stderr.on('data', (chunk: Buffer) => {
			collect(chunk, stderr);
		});
		child.once('error', (cause) => {
			failure ??= new Error(`Could not run ${command}: ${errorMessage(cause)}`, {cause});
		});
		child.once('close', (code, childSignal) => {
			clearTimeout(timeout);
			signal.removeEventListener('abort', abort);
			const text = Buffer.concat(stdout).toString('utf8');
			if (failure) {
				reject(failure);
			} else if (code !== 0) {
				const errorText = Buffer.concat(stderr).toString('utf8').trim();
				const detail = [text.trim(), errorText].filter(Boolean).map(outputTail).join('\n');
				reject(new Error(`${command} ${args[0] ?? ''} exited with ${code ?? childSignal}.\n${detail}`));
			} else {
				resolve(text);
			}
		});
		signal.addEventListener('abort', abort, {once: true});
		if (signal.aborted) {
			abort();
		}
	});
}
