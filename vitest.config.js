import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		globals: true,
		environment: 'node',
		include: ['tests/**/*.test.js'],
		setupFiles: ['./tests/setup.js'],
		// Tests that write real files need about a second, and several times that
		// on a busy machine; the default of 5 seconds then fails them at random.
		testTimeout: 20_000,
	},
});
