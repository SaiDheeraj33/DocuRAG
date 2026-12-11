import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', migrate: 'src/cli/migrate.ts' },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  clean: true,
  sourcemap: true,
  // Bundle the workspace package (it ships TypeScript source); leave real
  // dependencies to node_modules.
  noExternal: ['@docurag/shared'],
});
