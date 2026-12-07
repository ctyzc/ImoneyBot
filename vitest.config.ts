import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Тесты выполняются внутри настоящего рантайма workerd с настоящей локальной базой D1.
export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            APP_ENV: 'test',
            BOT_USERNAME: 'imoney_test_bot',
            BOT_TOKEN: '123456:TEST_TOKEN_FOR_AUTOMATED_TESTS',
            WEBHOOK_SECRET: 'test-webhook-secret',
            SESSION_SECRET: 'test-session-secret-at-least-32-characters',
            DEV_AUTH: '0',
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    define: { __DEV_AUTH__: 'true' },
    test: {
      setupFiles: ['./tests/setup.ts'],
      include: ['tests/**/*.test.ts'],
    },
  };
});
