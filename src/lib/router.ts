import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getWebApp } from './telegram';

/** Небольшой History-роутер: приложению нужны только путь и связь с кнопкой «Назад» Telegram. */
const listeners = new Set<() => void>();
let inAppDepth = 0;

function emit(): void {
  for (const listener of listeners) listener();
}

window.addEventListener('popstate', () => {
  inAppDepth = Math.max(0, inAppDepth - 1);
  emit();
});

export function navigate(path: string, options?: { replace?: boolean }): void {
  if (options?.replace) {
    window.history.replaceState(null, '', path);
  } else {
    window.history.pushState(null, '', path);
    inAppDepth += 1;
  }
  window.scrollTo(0, 0);
  emit();
}

/** При открытии по прямой ссылке истории нет: «Назад» ведёт на главную, а не закрывает приложение. */
export function goBack(): void {
  if (inAppDepth > 0) window.history.back();
  else navigate('/', { replace: true });
}

export function usePathname(): string {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => window.location.pathname,
  );
}

export function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  const patternParts = pattern.split('/').filter(Boolean);
  const pathParts = pathname.split('/').filter(Boolean);
  if (patternParts.length !== pathParts.length) return null;
  const params: Record<string, string> = {};
  for (let index = 0; index < patternParts.length; index += 1) {
    const part = patternParts[index]!;
    const value = pathParts[index]!;
    if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(value);
    else if (part !== value) return null;
  }
  return params;
}

/* Стек обработчиков кнопки «Назад»: открытое окно закрывается раньше, чем уходим со страницы. */
const backStack: { current: () => void }[] = [];
let telegramHandlerAttached = false;

function syncTelegramBackButton(): void {
  const app = getWebApp();
  if (!app) return;
  if (!telegramHandlerAttached) {
    app.BackButton.onClick(() => backStack.at(-1)?.current());
    telegramHandlerAttached = true;
  }
  if (backStack.length > 0) app.BackButton.show();
  else app.BackButton.hide();
}

export function useBackHandler(active: boolean, handler: () => void): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!active) return;
    backStack.push(ref);
    syncTelegramBackButton();
    return () => {
      backStack.splice(backStack.indexOf(ref), 1);
      syncTelegramBackButton();
    };
  }, [active]);
}
