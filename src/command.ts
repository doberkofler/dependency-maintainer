import {spawn} from 'node:child_process';
import {StringDecoder} from 'node:string_decoder';

import {errorMessage} from './config.js';

const OUTPUT_LIMIT = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;
const FAILURE_OUTPUT_PER_STREAM = 4000;

export type CommandErrorOptions = {
	readonly command: string;
	readonly exitCode: number | null;
	readonly signal: string | null;
	readonly output: string;
	readonly outputTruncated: boolean;
};

/** Preserves command failure details for diagnostics without changing the CLI message. */
export class CommandError extends Error {
	readonly command: string;
	readonly exitCode: number | null;
	readonly signal: string | null;
	readonly output: string;
	readonly outputTruncated: boolean;

	constructor(message: string, options: CommandErrorOptions, cause?: unknown) {
		super(message, cause === undefined ? undefined : {cause});
		this.name = 'CommandError';
		this.command = options.command;
		this.exitCode = options.exitCode;
		this.signal = options.signal;
		this.output = options.output;
		this.outputTruncated = options.outputTruncated;
	}
}

function outputTail(text: string): string {
	return text.length > FAILURE_OUTPUT_PER_STREAM ? `…${text.slice(-FAILURE_OUTPUT_PER_STREAM)}` : text;
}

type OutputStream = {readonly push: (chunk: Buffer) => void; readonly flush: () => void};

function createOutputStream(onLine: (line: string) => void): OutputStream {
	const decoder = new StringDecoder('utf8');
	let pending = '';
	const emit = (text: string): void => {
		pending += text;
		const lines = pending.split(/\r\n|\r|\n/u);
		pending = lines.pop() ?? '';
		for (const line of lines) {
			if (line.trim().length > 0) {
				onLine(line);
			}
		}
	};
	return {
		push(chunk) {
			emit(decoder.write(chunk));
		},
		flush() {
			emit(decoder.end());
			if (pending.trim().length > 0) {
				onLine(pending);
			}
			pending = '';
		},
	};
}

export async function runCommand(
	[command, ...args]: readonly [string, ...string[]],
	options: {
		readonly cwd: string;
		readonly signal: AbortSignal;
		readonly timeoutMs?: number;
		readonly onOutput?: (line: string) => void;
	},
): Promise<string> {
	const {cwd, signal, timeoutMs = DEFAULT_TIMEOUT_MS, onOutput} = options;
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe']});
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		const stdoutOutput = onOutput === undefined ? undefined : createOutputStream(onOutput);
		const stderrOutput = onOutput === undefined ? undefined : createOutputStream(onOutput);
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
			stdoutOutput?.push(chunk);
		});
		child.stderr.on('data', (chunk: Buffer) => {
			collect(chunk, stderr);
			stderrOutput?.push(chunk);
		});
		child.once('error', (cause) => {
			failure ??= new Error(`Could not run ${command}: ${errorMessage(cause)}`, {cause});
		});
		child.once('close', (code, childSignal) => {
			clearTimeout(timeout);
			signal.removeEventListener('abort', abort);
			stdoutOutput?.flush();
			stderrOutput?.flush();
			const text = Buffer.concat(stdout).toString('utf8');
			if (failure) {
				reject(failure);
			} else if (code !== 0) {
				const errorText = Buffer.concat(stderr).toString('utf8').trim();
				const stdoutTrimmed = text.trim();
				const outputTruncated = stdoutTrimmed.length > FAILURE_OUTPUT_PER_STREAM || errorText.length > FAILURE_OUTPUT_PER_STREAM;
				const detail = [stdoutTrimmed, errorText].filter(Boolean).map(outputTail).join('\n');
				reject(
					new CommandError(`${command} ${args[0] ?? ''} exited with ${code ?? childSignal}.\n${detail}`, {
						command: [command, ...args].join(' '),
						exitCode: code,
						signal: childSignal,
						output: detail,
						outputTruncated,
					}),
				);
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
