import { fromHex, hmacKey, hmacSign, hmacVerify } from '../lib/crypto';

export const INIT_DATA_MAX_AGE_SECONDS = 24 * 60 * 60;
const CLOCK_SKEW_SECONDS = 300;

export interface TelegramInitUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  allows_write_to_pm?: boolean;
  language_code?: string;
}

export interface VerifiedInitData {
  user: TelegramInitUser;
  authDate: number;
  startParam: string | null;
}

export type InitDataFailure = 'malformed' | 'bad_signature' | 'expired';

export type InitDataResult = { ok: true; data: VerifiedInitData } | { ok: false; reason: InitDataFailure };

/**
 * Официальный алгоритм Telegram: secret_key = HMAC_SHA256(bot_token, "WebAppData"),
 * hash = hex(HMAC_SHA256(data_check_string, secret_key)). В data_check_string входят
 * все полученные поля, кроме hash, отсортированные по ключу.
 */
export async function verifyInitData(
  initData: string,
  botToken: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<InitDataResult> {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  const signature = hash ? fromHex(hash) : null;
  if (!signature || signature.length !== 32) return { ok: false, reason: 'malformed' };

  const pairs: string[] = [];
  params.forEach((value, key) => {
    if (key !== 'hash') pairs.push(`${key}=${value}`);
  });
  pairs.sort();

  const secretKey = await hmacSign(await hmacKey('WebAppData'), botToken);
  const verified = await hmacVerify(await hmacKey(secretKey), signature, pairs.join('\n'));
  if (!verified) return { ok: false, reason: 'bad_signature' };

  // Содержимое разбирается только после проверки подписи.
  const authDate = Number(params.get('auth_date'));
  if (!Number.isInteger(authDate) || authDate <= 0) return { ok: false, reason: 'malformed' };
  if (nowSeconds - authDate > INIT_DATA_MAX_AGE_SECONDS || authDate - nowSeconds > CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: 'expired' };
  }

  let user: TelegramInitUser;
  try {
    user = JSON.parse(params.get('user') ?? '') as TelegramInitUser;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!Number.isSafeInteger(user?.id) || typeof user.first_name !== 'string') {
    return { ok: false, reason: 'malformed' };
  }

  return { ok: true, data: { user, authDate, startParam: params.get('start_param') } };
}
