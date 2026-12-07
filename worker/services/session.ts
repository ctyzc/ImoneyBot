import { hmacKey, hmacSign, hmacVerify, fromHex, toHex } from '../lib/crypto';

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const EXPORT_LINK_TTL_MS = 5 * 60 * 1000;

/**
 * Stateless-токены: подпись HMAC проверяется без обращения к базе,
 * поэтому авторизация запросов не расходует лимиты D1.
 */
async function sign(secret: string, payload: string): Promise<string> {
  return toHex(await hmacSign(await hmacKey(secret), payload));
}

async function verify(secret: string, payload: string, signatureHex: string): Promise<boolean> {
  const signature = fromHex(signatureHex);
  if (!signature) return false;
  return hmacVerify(await hmacKey(secret), signature, payload);
}

export async function createSessionToken(secret: string, userId: string, now = Date.now()) {
  const expiresAt = now + SESSION_TTL_MS;
  const payload = `s.${userId}.${expiresAt}`;
  return { token: `${payload}.${await sign(secret, payload)}`, expiresAt };
}

export type SessionCheck = { ok: true; userId: string } | { ok: false; expired: boolean };

export async function verifySessionToken(secret: string, token: string, now = Date.now()): Promise<SessionCheck> {
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 's') return { ok: false, expired: false };
  const [, userId, expiresAt, signature] = parts as [string, string, string, string];
  if (!(await verify(secret, `s.${userId}.${expiresAt}`, signature))) return { ok: false, expired: false };
  if (Number(expiresAt) <= now) return { ok: false, expired: true };
  return { ok: true, userId };
}

/** Короткоживущая подпись для скачивания экспорта: WebView Telegram не может добавить заголовок авторизации. */
export async function createExportToken(secret: string, userId: string, tripId: string, format: string, now = Date.now()) {
  const expiresAt = now + EXPORT_LINK_TTL_MS;
  const payload = `e.${userId}.${tripId}.${format}.${expiresAt}`;
  return `${userId}.${expiresAt}.${await sign(secret, payload)}`;
}

export async function verifyExportToken(secret: string, token: string, tripId: string, format: string, now = Date.now()) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [userId, expiresAt, signature] = parts as [string, string, string];
  if (!(await verify(secret, `e.${userId}.${tripId}.${format}.${expiresAt}`, signature))) return null;
  if (Number(expiresAt) <= now) return null;
  return userId;
}
