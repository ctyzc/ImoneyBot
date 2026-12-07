import type { ContentfulStatusCode } from 'hono/utils/http-status';

/**
 * Ошибка с кодом для клиента. Клиент показывает переведённое сообщение по коду,
 * а message — запасной русский текст для прочих потребителей API.
 */
export class AppError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const errors = {
  unauthorized: () => new AppError(401, 'UNAUTHORIZED', 'Требуется авторизация через Telegram.'),
  authExpired: () => new AppError(401, 'AUTH_EXPIRED', 'Сессия устарела. Откройте приложение заново.'),
  // Одинаковый ответ для чужой и несуществующей поездки: не раскрываем факт её существования.
  tripAccess: () => new AppError(403, 'TRIP_ACCESS_DENIED', 'Нет доступа к этой поездке.'),
  forbidden: (message = 'Недостаточно прав для этого действия.') => new AppError(403, 'FORBIDDEN', message),
  notFound: (message = 'Запись не найдена.') => new AppError(404, 'NOT_FOUND', message),
  conflict: () =>
    new AppError(409, 'VERSION_CONFLICT', 'Данные уже изменил другой участник. Обновите их и повторите действие.'),
  validation: (details?: unknown) => new AppError(400, 'VALIDATION_ERROR', 'Проверьте введённые данные.', details),
  inviteExpired: () => new AppError(410, 'INVITE_EXPIRED', 'Приглашение устарело или уже недействительно.'),
  rateLimited: () => new AppError(429, 'RATE_LIMITED', 'Слишком много запросов. Подождите немного.'),
};
