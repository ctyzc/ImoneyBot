import type { ThemePreference } from '../../shared/types';
import { applyTelegramColors, getWebApp } from './telegram';

export const ACCENT_PRESETS = [
  { id: 'blue', color: '#2F80ED' },
  { id: 'pink', color: '#E0529C' },
  { id: 'purple', color: '#7C5CE0' },
  { id: 'green', color: '#23A26D' },
  { id: 'orange', color: '#F0822B' },
  { id: 'red', color: '#DE4747' },
] as const;

export const DEFAULT_ACCENT = ACCENT_PRESETS[0].color;

const STORAGE_KEY = 'imoney:appearance';

function channel(value: number): number {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function parseHex(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(rgb: [number, number, number]): string {
  return `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
}

export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Цвет текста на акцентной кнопке. Подписи кнопок жирные, для них достаточно контраста 3:1 (WCAG AA). */
export function readableOn(background: string): string {
  return contrastRatio(background, '#ffffff') >= 3 ? '#ffffff' : '#111418';
}

/** Акцент как цвет текста: слишком близкий к фону цвет сдвигается, пока не станет читаемым. */
function inkFor(accent: string, surface: string): string {
  const target = luminance(surface) > 0.5 ? [0, 0, 0] : [255, 255, 255];
  const rgb = parseHex(accent);
  let current = accent;
  for (let step = 1; step <= 10 && contrastRatio(current, surface) < 4.5; step += 1) {
    const mix = step / 10;
    current = toHex(rgb.map((value, index) => value + (target[index]! - value) * mix) as [number, number, number]);
  }
  return current;
}

export function resolveTheme(preference: ThemePreference): 'light' | 'dark' {
  if (preference !== 'system') return preference;
  const app = getWebApp();
  if (app) return app.colorScheme;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

let current: { theme: ThemePreference; accent: string } = { theme: 'system', accent: DEFAULT_ACCENT };

export function applyAppearance(theme: ThemePreference, accent: string): void {
  current = { theme, accent };
  const resolved = resolveTheme(theme);
  const root = document.documentElement;
  root.dataset.theme = resolved;

  const surface = resolved === 'dark' ? '#1f2226' : '#ffffff';
  const [r, g, b] = parseHex(accent);
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--accent-ink', inkFor(accent, surface));
  root.style.setProperty('--accent-soft', `rgb(${r} ${g} ${b} / ${resolved === 'dark' ? 0.2 : 0.12})`);
  root.style.setProperty('--on-accent', readableOn(accent));

  applyTelegramColors(resolved === 'dark' ? '#16181b' : '#f4f5f7');

  // Только чтобы не мигать чужой темой при запуске. Источник истины — профиль в базе.
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Хранилище может быть недоступно: это не влияет на работу.
  }
}

export function initAppearance(): void {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) current = JSON.parse(stored) as typeof current;
  } catch {
    // Используем значения по умолчанию.
  }
  applyAppearance(current.theme, current.accent);

  const reapply = () => {
    if (current.theme === 'system') applyAppearance(current.theme, current.accent);
  };
  getWebApp()?.onEvent('themeChanged', reapply);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', reapply);
}

/**
 * Экранная клавиатура: окна привязаны к видимой области, а не к разнице высот.
 * WebView одних платформ сжимается под клавиатуру, других нет, а innerHeight может отставать.
 */
export function initViewportTracking(): void {
  const viewport = window.visualViewport;
  let fullHeight = 0;
  let lastWidth = 0;
  const update = () => {
    const root = document.documentElement.style;
    const height = viewport?.height ?? window.innerHeight;
    if (window.innerWidth !== lastWidth) {
      lastWidth = window.innerWidth;
      fullHeight = 0;
    }
    fullHeight = Math.max(fullHeight, height);
    root.setProperty('--visual-top', `${viewport?.offsetTop ?? 0}px`);
    root.setProperty('--visual-height', `${height}px`);
    // Над клавиатурой отступ для домашней полоски не нужен.
    root.setProperty('--sheet-safe-bottom', fullHeight - height > 120 ? '0px' : 'var(--safe-bottom)');
  };
  viewport?.addEventListener('resize', update);
  viewport?.addEventListener('scroll', update);
  window.addEventListener('resize', update);
  getWebApp()?.onEvent('viewportChanged', update);
  update();
}
