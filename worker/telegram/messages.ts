import { formatMoney, type CurrencyCode, type SplitMethod } from '../../shared/finance';
import { escapeHtml as h } from './api';

/**
 * Все тексты бота собраны здесь. Для английского языка достаточно добавить второй набор
 * и выбирать его по users.locale.
 */
export const botText = {
  openApp: "Открыть I'Money",
  openSettings: 'Открыть настройки',
  viewTrip: 'Посмотреть поездку',
  openFriends: 'Открыть друзей',
  start: (name: string) =>
    `Привет, ${h(name)}! 👋\n\nI'Money помогает вести общие расходы в поездках: кто сколько заплатил, сколько осталось от бюджета и кто кому должен.\n\nУведомления включены. Нажмите кнопку, чтобы начать.`,
  app: "Откройте I'Money:",
  settings: 'Тема, акцентный цвет и уведомления — в настройках приложения:',
  help:
    "<b>Как пользоваться I'Money</b>\n\n" +
    '1. Откройте приложение и создайте поездку.\n' +
    '2. Пригласите друзей ссылкой.\n' +
    '3. Добавляйте расходы: по умолчанию они делятся поровну.\n' +
    '4. На вкладке «Баланс» видно, кто кому должен.\n\n' +
    '<b>Команды</b>\n/app — открыть приложение\n/settings — настройки\n/help — эта справка',
  unknown: 'Я понимаю команды /start, /app, /settings и /help.',
};

function splitLabel(method: SplitMethod, participantCount: number): string {
  switch (method) {
    case 'equal':
    case 'selected':
      return `поровну между участниками: ${participantCount}`;
    case 'percent':
      return `по процентам, участников: ${participantCount}`;
    case 'exact':
      return `по суммам, участников: ${participantCount}`;
  }
}

export const notificationText = {
  tripInvite: (actor: string, trip: string) =>
    `✈️ <b>${h(actor)}</b> приглашает вас в поездку «${h(trip)}».`,
  friendRequest: (actor: string) => `👋 <b>${h(actor)}</b> хочет добавить вас в друзья в I'Money.`,
  friendAccepted: (actor: string) => `🤝 <b>${h(actor)}</b> теперь у вас в друзьях.`,
  expenseAdded: (args: {
    trip: string;
    actor: string;
    title: string;
    amountMinor: number;
    currency: CurrencyCode;
    payer: string;
    method: SplitMethod;
    participantCount: number;
  }) =>
    `Новый расход в поездке «${h(args.trip)}»\n\n` +
    `<b>${h(args.actor)}</b> добавил(а) расход:\n` +
    `${h(args.title)} — ${formatMoney(args.amountMinor, args.currency)}\n` +
    `Оплатил(а): ${h(args.payer)}\n` +
    `Разделение: ${splitLabel(args.method, args.participantCount)}`,
  budgetChanged: (args: { trip: string; actor: string; budgetMinor: number | null; currency: CurrencyCode }) =>
    `💰 <b>${h(args.actor)}</b> изменил(а) бюджет поездки «${h(args.trip)}»: ` +
    (args.budgetMinor === null ? 'лимит убран.' : `теперь ${formatMoney(args.budgetMinor, args.currency)}.`),
  settlementRequest: (args: { trip: string; sender: string; amountMinor: number; currency: CurrencyCode }) =>
    `💸 Поездка «${h(args.trip)}»: <b>${h(args.sender)}</b> отправил(а) вам ${formatMoney(args.amountMinor, args.currency)}.\n` +
    'Подтвердите, что получили перевод.',
  settlementConfirmed: (args: { trip: string; receiver: string; amountMinor: number; currency: CurrencyCode }) =>
    `✅ Поездка «${h(args.trip)}»: <b>${h(args.receiver)}</b> подтвердил(а) получение ${formatMoney(args.amountMinor, args.currency)}.`,
};
