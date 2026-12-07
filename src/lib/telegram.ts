/** Минимальное типизированное подмножество официального Telegram WebApp API. */
interface TelegramBackButton {
  show(): void;
  hide(): void;
  onClick(callback: () => void): void;
  offClick(callback: () => void): void;
}

interface TelegramHaptics {
  impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void;
  notificationOccurred(type: 'error' | 'success' | 'warning'): void;
  selectionChanged(): void;
}

export interface TelegramWebApp {
  initData: string;
  initDataUnsafe: { start_param?: string };
  version: string;
  platform: string;
  colorScheme: 'light' | 'dark';
  isFullscreen?: boolean;
  BackButton: TelegramBackButton;
  HapticFeedback?: TelegramHaptics;
  ready(): void;
  expand(): void;
  isVersionAtLeast(version: string): boolean;
  disableVerticalSwipes?(): void;
  requestFullscreen?(): void;
  exitFullscreen?(): void;
  setHeaderColor(color: string): void;
  setBackgroundColor(color: string): void;
  setBottomBarColor?(color: string): void;
  onEvent(event: string, callback: () => void): void;
  offEvent(event: string, callback: () => void): void;
  openLink(url: string): void;
  openTelegramLink(url: string): void;
  downloadFile?(params: { url: string; file_name: string }, callback?: (accepted: boolean) => void): void;
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

/** Скрипт Telegram есть и вне Telegram, но initData там пуст: такой запуск не считается запуском в Telegram. */
export function getWebApp(): TelegramWebApp | null {
  const app = window.Telegram?.WebApp;
  return app && app.initData ? app : null;
}

function supports(version: string): boolean {
  const app = getWebApp();
  return Boolean(app && app.isVersionAtLeast(version));
}

export function initTelegramChrome(): void {
  const app = getWebApp();
  if (!app) return;
  app.ready();
  app.expand();
  // Иначе прокрутка длинного списка вниз может свернуть приложение.
  if (supports('7.7')) app.disableVerticalSwipes?.();
}

export function fullscreenSupported(): boolean {
  const app = getWebApp();
  return Boolean(app && supports('8.0') && ['ios', 'android'].includes(app.platform));
}

export function toggleFullscreen(): void {
  const app = getWebApp();
  if (!app) return;
  if (app.isFullscreen) app.exitFullscreen?.();
  else app.requestFullscreen?.();
}

export function haptic(kind: 'success' | 'error' | 'warning' | 'tap'): void {
  const haptics = getWebApp()?.HapticFeedback;
  if (!haptics || !supports('6.1')) return;
  if (kind === 'tap') haptics.selectionChanged();
  else haptics.notificationOccurred(kind);
}

export function applyTelegramColors(background: string): void {
  const app = getWebApp();
  if (!app) return;
  if (supports('6.9')) app.setHeaderColor(background);
  if (supports('6.1')) app.setBackgroundColor(background);
  if (supports('7.10')) app.setBottomBarColor?.(background);
}

export function openTelegramLink(url: string): void {
  const app = getWebApp();
  if (app) app.openTelegramLink(url);
  else window.open(url, '_blank', 'noopener');
}

export function shareLink(url: string, text: string): void {
  const share = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  openTelegramLink(share);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Скачивание файла: в WebView Telegram обычная ссылка с download не работает. */
export function downloadFile(url: string, fileName: string): void {
  const app = getWebApp();
  if (app?.downloadFile && supports('8.0')) {
    app.downloadFile({ url, file_name: fileName });
    return;
  }
  if (app) {
    app.openLink(url);
    return;
  }
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
}
