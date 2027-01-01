import {expect, test} from 'vitest';

import {CommandError, runCommand} from '../src/command.js';

const WAIT = [process.execPath, '-e', 'setInterval(() => {}, 1000)'] as const;

test('aborting a running command stops the child and reports interruption', async () => {
	const controller = new AbortController();
	const result = runCommand(WAIT, {cwd: process.cwd(), signal: controller.signal});
	controller.abort();
	await expect(result).rejects.toThrow('Interrupted');
});

test('timeouts are reported separately from nonzero exits', async () => {
	const options = {cwd: process.cwd(), signal: new AbortController().signal};
	await expect(runCommand(WAIT, {...options, timeoutMs: 50})).rejects.toThrow('timed out');
	await expect(runCommand([process.execPath, '-e', 'console.log("reason"); process.exitCode = 4'], options)).rejects.toThrow(
		/exited with 4.*reason/s,
	);
});

test('nonzero exits include diagnostics from both stdout and stderr', async () => {
	const options = {cwd: process.cwd(), signal: new AbortController().signal};
	await expect(
		runCommand(
			[
				process.execPath,
				'-e',
				'console.log("stdout diagnostic: oxlint rule failed"); console.error("stderr diagnostic: wrapper lifecycle"); process.exitCode = 2',
			],
			options,
		),
	).rejects.toThrow(/exited with 2[\s\S]*stdout diagnostic: oxlint rule failed[\s\S]*stderr diagnostic: wrapper lifecycle/);
});

test('nonzero exits preserve command, exit code, and output truncation for diagnostics', async () => {
	const options = {cwd: process.cwd(), signal: new AbortController().signal};
	let captured: unknown;
	try {
		await runCommand(
			[process.execPath, '-e', 'console.log("x".repeat(5000)); console.error("failure detail"); process.exitCode = 3'],
			options,
		);
	} catch (error) {
		captured = error;
	}
	expect(captured).toBeInstanceOf(CommandError);
	const error = captured as CommandError;
	expect(error.exitCode).toBe(3);
	expect(error.signal).toBeNull();
	expect(error.command).toContain(process.execPath);
	expect(error.output).toContain('failure detail');
	expect(error.output.startsWith('…')).toBe(true);
	expect(error.outputTruncated).toBe(true);
});

test('streams completed output lines and flushes trailing output', async () => {
	const lines: string[] = [];
	await runCommand(
		[
			process.execPath,
			'-e',
			'process.stdout.write("first line\\nsec"); setTimeout(() => { process.stdout.write("ond line\\ntrailing"); process.stderr.write("stderr line\\n"); }, 10);',
		],
		{cwd: process.cwd(), signal: new AbortController().signal, onOutput: (line) => lines.push(line)},
	);
	expect(lines.sort()).toEqual(['first line', 'second line', 'stderr line', 'trailing'].sort());
});
