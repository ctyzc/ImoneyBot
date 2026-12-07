function parseLocalDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year!, month! - 1, day!);
}

const dayMonth = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' });
const dayMonthYear = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', year: 'numeric' });
const dateTime = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function formatDate(value: string): string {
  return dayMonthYear.format(parseLocalDate(value)).replace(' г.', '');
}

export function formatShortDate(value: string): string {
  return dayMonth.format(parseLocalDate(value));
}

export function formatDateRange(start: string, end: string): string {
  if (start === end) return formatDate(start);
  if (start.slice(0, 4) === end.slice(0, 4)) return `${formatShortDate(start)} — ${formatDate(end)}`;
  return `${formatDate(start)} — ${formatDate(end)}`;
}

export function formatTimestamp(ms: number): string {
  return dateTime.format(new Date(ms));
}

export function formatPercent(bp: number): string {
  const value = bp / 100;
  return `${Number.isInteger(value) ? value : value.toFixed(1).replace('.', ',')}%`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = [...(parts[0] ?? '?')][0] ?? '?';
  const second = parts[1] ? [...parts[1]][0] : '';
  return `${first}${second ?? ''}`.toUpperCase();
}
