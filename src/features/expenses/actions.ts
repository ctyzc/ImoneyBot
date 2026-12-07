import type { Expense, Trip } from '../../../shared/types';
import { toast, toastError } from '../../components/ui';
import { t } from '../../lib/i18n';
import { api } from '../../services/api';
import { invalidate } from '../../services/queryStore';

/** Удаляет расход и предлагает отменить: запись остаётся в базе с пометкой. */
export async function deleteExpense(trip: Trip, expense: Expense): Promise<void> {
  await api(`/trips/${trip.id}/expenses/${expense.id}`, { method: 'DELETE', body: { version: expense.version } });
  await invalidate(`/trips/${trip.id}`, '/trips');
  toast(t('expense.deleted'), {
    action: {
      label: t('expense.undo'),
      run: () => {
        void restoreExpense(trip, expense.id);
      },
    },
  });
}

export async function restoreExpense(trip: Trip, expenseId: string): Promise<void> {
  try {
    await api(`/trips/${trip.id}/expenses/${expenseId}/restore`, { method: 'POST' });
    await invalidate(`/trips/${trip.id}`, '/trips');
    toast(t('expense.restored'));
  } catch (error) {
    toastError(error);
  }
}
