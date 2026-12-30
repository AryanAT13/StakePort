import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': path('./src'),
      // A build-time guard in Next.js. It has nothing to guard in tests.
      'server-only': path('./tests/empty.ts'),
    },
  },
  test: {
    environment: 'node',
    // Set here so tests never read, or depend on, a developer's .env.local.
    env: {
      JWT_SECRET: 'test-secret-test-secret-test-secret-0000',
      PINATA_JWT: 'test-pinata',
      INTERNAL_API_KEY: 'test-internal',
      NEXT_PUBLIC_ASSET_FACTORY_ADDRESS: '0x00000000000000000000000000000000000fac70',
    },
    mockReset: true,
  },
});
