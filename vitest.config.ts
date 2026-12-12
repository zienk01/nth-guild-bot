import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const aliases: Record<string, string> = {
  '@nth/shared': fileURLToPath(new URL('./packages/shared/src/index.ts', import.meta.url)),
};

const dbEntry = fileURLToPath(new URL('./packages/db/src/index.ts', import.meta.url));
if (existsSync(dbEntry)) {
  aliases['@nth/db'] = dbEntry;
}

export default defineConfig({
  resolve: {
    alias: aliases,
  },
  test: {
    environment: 'node',
    include: ['packages/*/tests/**/*.test.ts', 'apps/*/tests/**/*.test.ts'],
  },
});
