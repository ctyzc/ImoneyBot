export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_ENV: string;
  BOT_USERNAME: string;
  BOT_TOKEN: string;
  WEBHOOK_SECRET: string;
  SESSION_SECRET: string;
  DEV_AUTH?: string;
}

export type AppContext = {
  Bindings: Env;
  Variables: { userId: string };
};

declare global {
  /** Подставляется Vite: true только при `vite dev` и в тестах. */
  const __DEV_AUTH__: boolean;
}
