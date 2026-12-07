import { cloudflare } from '@cloudflare/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss(), cloudflare()],
  define: {
    // Dev-вход с тестовыми пользователями физически вырезается из production-сборки.
    __DEV_AUTH__: JSON.stringify(command === 'serve'),
  },
  // Порт 5173 занят параллельным проектом Codex; strictPort не даёт незаметно уйти на чужой порт.
  server: { port: 5183, strictPort: true },
  preview: { port: 5183, strictPort: true },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 700,
  },
}));
