import {fileURLToPath} from 'node:url';

import {defineConfig} from 'vitest/config';

// Vite loads its configuration through the module's default export.
export default defineConfig({
	// Use the CLI's exact build and source maps in both processes. Mixing Vite's TS
	// transform with tsc output counts some functions twice at different columns.
	resolve: {alias: {'../src': fileURLToPath(new URL('./dist', import.meta.url))}},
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
			exclude: ['src/browser/**', 'src/ui/**', 'dist/browser/**', 'dist/ui/**', 'dist/dashboardIcons.js', 'dist/dashboardClient.bundle.js'],
			reporter: ['text', 'html'],
			thresholds: {statements: 90, lines: 90, functions: 90, branches: 85},
		},
	},
});
