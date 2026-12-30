import {expect, test} from 'vitest';

import {runCommand} from '../src/command.js';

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
