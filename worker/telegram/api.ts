export interface InlineButton {
  text: string;
  /** Абсолютный HTTPS-адрес Mini App. */
  webAppUrl: string;
}

export type SendResult =
  | { ok: true }
  | { ok: false; reason: 'blocked' | 'rate_limited' | 'bad_request' | 'network' | 'server' };

/** В логи попадает только код результата: URL содержит токен бота и не логируется никогда. */
export async function sendMessage(
  botToken: string,
  chatId: number,
  text: string,
  button?: InlineButton,
): Promise<SendResult> {
  const body: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  };
  if (button) {
    body.reply_markup = { inline_keyboard: [[{ text: button.text, web_app: { url: button.webAppUrl } }]] };
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      console.warn('Telegram sendMessage failed: network');
      return { ok: false, reason: 'network' };
    }

    if (response.ok) return { ok: true };

    const status = response.status;
    if (status === 403) return { ok: false, reason: 'blocked' };
    if (status === 429) {
      const payload = (await response.json().catch(() => null)) as { parameters?: { retry_after?: number } } | null;
      const retryAfter = payload?.parameters?.retry_after ?? 60;
      // Короткую паузу можно переждать; длинную — нет, Worker не должен висеть.
      if (attempt === 0 && retryAfter <= 3) {
        await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
        continue;
      }
      console.warn('Telegram sendMessage failed: 429');
      return { ok: false, reason: 'rate_limited' };
    }
    console.warn('Telegram sendMessage failed', { status });
    return { ok: false, reason: status >= 500 ? 'server' : 'bad_request' };
  }
  return { ok: false, reason: 'rate_limited' };
}

/** Методы настройки бота. В тексте ошибки только описание от Telegram: URL с токеном не попадает никуда. */
export async function callBotApi<T>(botToken: string, method: string, body: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const payload = (await response.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
  if (!payload?.ok) throw new Error(`${method}: ${payload?.description ?? response.status}`);
  return payload.result as T;
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
