import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { vi } from 'vitest';
import type { ExpenseInput } from '../shared/schemas';
import type { AuthResponse, Expense, Me, Trip } from '../shared/types';
import { app } from '../worker/index';
import type { Env } from '../worker/env';

export const testEnv = env as unknown as Env;
const BOT_TOKEN = testEnv.BOT_TOKEN;

async function hmacHex(key: BufferSource, message: string): Promise<string> {
  const buffer = await hmacRaw(key, message);
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hmacRaw(key: BufferSource, message: string): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', imported, new TextEncoder().encode(message));
}

/** Независимая реализация алгоритма Telegram: подписывает initData так же, как клиент Telegram. */
export async function signInitData(
  fields: Record<string, string>,
  botToken: string = BOT_TOKEN,
): Promise<string> {
  const check = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n');
  const secret = await hmacRaw(new TextEncoder().encode('WebAppData'), botToken);
  const hash = await hmacHex(secret, check);
  return new URLSearchParams({ ...fields, hash }).toString();
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export async function initDataFor(
  user: { id: number; first_name: string; username?: string; allows_write_to_pm?: boolean },
  extra: Record<string, string> = {},
): Promise<string> {
  return signInitData({ auth_date: String(nowSeconds()), query_id: 'AAHtest', user: JSON.stringify(user), ...extra });
}

export interface ApiResponse<T> {
  status: number;
  body: T;
  headers: Headers;
}

export async function request<T = any>(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
    env?: Partial<Env>;
    origin?: string;
  } = {},
): Promise<ApiResponse<T>> {
  const ctx = createExecutionContext();
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.fetch(
    new Request(`${options.origin ?? 'https://imoney.test'}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    { ...testEnv, ...options.env },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Экспорт CSV приходит текстом.
  }
  return { status: response.status, body: body as T, headers: response.headers };
}

let telegramIdCounter = 1000;

export interface TestUser {
  token: string;
  me: Me;
}

/** Настоящий вход через подписанные initData, без обхода авторизации. */
export async function login(firstName: string, username?: string, allowsWrite = false): Promise<TestUser> {
  telegramIdCounter += 1;
  const initData = await initDataFor({
    id: telegramIdCounter,
    first_name: firstName,
    ...(username ? { username } : {}),
    ...(allowsWrite ? { allows_write_to_pm: true } : {}),
  });
  const { status, body } = await request<AuthResponse>('/api/auth/telegram', {
    method: 'POST',
    body: { initData },
    // Лимит входов считается по IP: у каждого тестового пользователя свой адрес.
    headers: { 'CF-Connecting-IP': `10.0.0.${telegramIdCounter}` },
  });
  if (status !== 200) throw new Error(`login failed: ${status} ${JSON.stringify(body)}`);
  return { token: body.token, me: body.me };
}

let keyCounter = 0;
export function idempotencyKey(): string {
  keyCounter += 1;
  return `test-key-${Date.now()}-${keyCounter}`;
}

export async function createTrip(user: TestUser, overrides: Record<string, unknown> = {}): Promise<Trip> {
  const { status, body } = await request<{ trip: Trip }>('/api/trips', {
    method: 'POST',
    token: user.token,
    headers: { 'Idempotency-Key': idempotencyKey() },
    body: {
      title: 'Италия 2027',
      destination: 'Рим',
      startDate: '2027-06-01',
      endDate: '2027-06-10',
      currency: 'EUR',
      budgetMinor: 100_000,
      ...overrides,
    },
  });
  if (status !== 201) throw new Error(`createTrip failed: ${status} ${JSON.stringify(body)}`);
  return body.trip;
}

/** Присоединение через настоящую ссылку-приглашение. */
export async function joinTrip(owner: TestUser, tripId: string, joiner: TestUser): Promise<void> {
  const link = await request<{ url: string }>(`/api/trips/${tripId}/invites`, { method: 'POST', token: owner.token, body: {} });
  const token = link.body.url.split('startapp=trip_')[1]!;
  const accepted = await request(`/api/invites/${token}/accept`, { method: 'POST', token: joiner.token });
  if (accepted.status !== 200) throw new Error(`join failed: ${accepted.status}`);
}

export function expenseBody(
  paidBy: string,
  participants: string[],
  amountMinor: number,
  overrides: Partial<ExpenseInput> = {},
) {
  return {
    title: 'Ресторан',
    category: 'food',
    amountMinor,
    paidBy,
    split: { method: 'equal', participants },
    expenseDate: '2027-06-02',
    ...overrides,
  };
}

export async function addExpense(user: TestUser, tripId: string, body: unknown, key = idempotencyKey()) {
  return request<Expense>(`/api/trips/${tripId}/expenses`, {
    method: 'POST',
    token: user.token,
    headers: { 'Idempotency-Key': key },
    body,
  });
}

export interface RecordedMessage {
  chatId: number;
  text: string;
  replyMarkup?: { inline_keyboard: { text: string; web_app?: { url: string } }[][] };
}

/**
 * Перехватывает запросы к Telegram Bot API: в тестах они не уходят наружу.
 * `respond` позволяет имитировать ошибки API.
 */
export function mockTelegram(respond: (message: RecordedMessage) => Response = () => Response.json({ ok: true, result: {} })) {
  const messages: RecordedMessage[] = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith('https://api.telegram.org/')) throw new Error(`Unexpected outbound request: ${url}`);
    const payload = JSON.parse(String(init?.body)) as { chat_id: number; text: string; reply_markup?: RecordedMessage['replyMarkup'] };
    const message: RecordedMessage = { chatId: payload.chat_id, text: payload.text, replyMarkup: payload.reply_markup };
    messages.push(message);
    return respond(message);
  });
  return { messages, restore: () => spy.mockRestore() };
}
