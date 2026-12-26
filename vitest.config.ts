import { defineConfig } from 'vitest/config';
import path from 'node:path';
export default defineConfig({ resolve: { alias: { '@core': path.resolve('src/shared/core/index.ts') } }, test: { include: ['tests/**/*.test.ts'], testTimeout: 60000 } });
