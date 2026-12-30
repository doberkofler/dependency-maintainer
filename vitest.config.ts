import {defineConfig} from 'vitest/config';

// Vite loads its configuration through the module's default export.
export default defineConfig({
	test: {
		environment: 'node',
		include: ['test/**/*.test.ts'],
		testTimeout: 60_000,
		hookTimeout: 60_000,
		coverage: {
			provider: 'v8',
			// Include compiled subprocesses before source-map remapping and unimported TypeScript sources.
			autoAttachSubprocess: true,
			include: ['src/**/*.ts', 'dist/**/*.js'],
			reporter: ['text', 'html'],
		},
	},
});
