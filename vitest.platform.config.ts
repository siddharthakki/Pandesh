import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: { alias: { vscode: resolve(process.cwd(), 'src/test/mocks/vscode.ts') } },
  test: {
    environment: 'node',
    include: ['core/test/platform/**/*.platform.test.ts'],
    globalSetup: ['src/test/setup/runFolder.ts'],
    setupFiles: ['src/test/setup/isolatedProfile.ts', 'src/test/setup/agentPanelHydration.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
