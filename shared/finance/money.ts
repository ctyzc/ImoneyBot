/**
 * Денежные значения всегда хранятся целыми числами в минимальных единицах
 * (сотых долях основной единицы). Этот модуль — единственное место, где
 * пользовательский ввод превращается в minor units и обратно.
 */

export const CURRENCIES = {
  EUR: { code: 'EUR', symbol: '€', minorDigits: 2, name: 'Евро' },
  USD: { code: 'USD', symbol: '$', minorDigits: 2, name: 'Доллар США' },
  RSD: { code: 'RSD', symbol: 'дин.', minorDigits: 2, name: 'Сербский динар' },
  RUB: { code: 'RUB', symbol: '₽', minorDigits: 2, name: 'Российский рубль' },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;
export const CURRENCY_CODES = Object.keys(CURRENCIES) as CurrencyCode[];

/** Верхняя граница одной суммы: 1 млрд основных единиц. amount × 10000 остаётся безопасным целым. */
export const MAX_AMOUNT_MINOR = 100_000_000_000;

export function isCurrencyCode(value: string): value is CurrencyCode {
  return Object.prototype.hasOwnProperty.call(CURRENCIES, value);
}

export function isValidMinor(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_AMOUNT_MINOR;
}

/**
 * Разбирает ввод вида «12,5», «1 200.75» в minor units без арифметики с плавающей точкой.
 * Возвращает null для некорректного ввода и лишних знаков после разделителя.
 */
export function parseAmountToMinor(input: string, currency: CurrencyCode = 'EUR'): number | null {
  const digits = CURRENCIES[currency].minorDigits;
  const cleaned = input.trim().replace(/[\s  ]/g, '').replace(',', '.');
  const match = /^(\d+)(?:\.(\d*))?$|^\.(\d+)$/.exec(cleaned);
  if (!match) return null;
  const whole = match[1] ?? '0';
  const fraction = match[2] ?? match[3] ?? '';
  if (fraction.length > digits) return null;
  const composed = whole.replace(/^0+(?=\d)/, '') + fraction.padEnd(digits, '0');
  if (composed.length > 15) return null;
  const minor = Number(composed);
  return isValidMinor(minor) ? minor : null;
}

/** Строковое представление для полей ввода: 1250 → «12.50». */
export function minorToInput(minor: number, currency: CurrencyCode = 'EUR'): string {
  const digits = CURRENCIES[currency].minorDigits;
  const sign = minor < 0 ? '-' : '';
  const abs = String(Math.abs(minor)).padStart(digits + 1, '0');
  const whole = abs.slice(0, abs.length - digits);
  const fraction = abs.slice(abs.length - digits);
  return `${sign}${whole}.${fraction}`;
}

/** Форматирует сумму для интерфейса: 123450 → «1 234,50 €». Целые суммы — без копеек. */
export function formatMoney(minor: number, currency: CurrencyCode, options?: { keepZeros?: boolean }): string {
  const { symbol, minorDigits } = CURRENCIES[currency];
  const raw = minorToInput(Math.abs(minor), currency);
  const [whole = '0', fraction = ''] = raw.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const showFraction = options?.keepZeros || Number(fraction) !== 0;
  const sign = minor < 0 ? '−' : '';
  const amount = showFraction && minorDigits > 0 ? `${grouped},${fraction}` : grouped;
  return `${sign}${amount} ${symbol}`;
}

/** Разбирает проценты «33,33» в базисные пункты (сотые доли процента): 3333. */
export function parsePercentToBp(input: string): number | null {
  const cleaned = input.trim().replace(',', '.');
  const match = /^(\d{1,3})(?:\.(\d{0,2}))?$/.exec(cleaned);
  if (!match) return null;
  const bp = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return bp <= 10_000 ? bp : null;
}

export function bpToInput(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const rest = bp % 100;
  return rest === 0 ? String(whole) : `${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}`;
}
