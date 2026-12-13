import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'drizzle-kit';
import { loadWorkspaceEnvFile } from './src/cli-env.js';

loadWorkspaceEnvFile(dirname(fileURLToPath(import.meta.url)));

export default defineConfig({
  schema: './src/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? '',
  },
});
