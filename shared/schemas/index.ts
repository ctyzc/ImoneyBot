import { z } from 'zod';
import { CURRENCY_CODES, MAX_AMOUNT_MINOR, type CurrencyCode } from '../finance';
import { EXPENSE_CATEGORIES } from '../types';

const isRealDate = (value: string) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isRealDate);
export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const idSchema = z.string().min(1).max(64).regex(/^[A-Za-z0-9-]+$/);
export const minorSchema = z.number().int().min(0).max(MAX_AMOUNT_MINOR);
export const positiveMinorSchema = z.number().int().min(1).max(MAX_AMOUNT_MINOR);

const currencySchema = z.enum(CURRENCY_CODES as [CurrencyCode, ...CurrencyCode[]]);

export const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(64),
});

export const updatePreferencesSchema = z
  .object({
    theme: z.enum(['system', 'light', 'dark']),
    accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    notificationLevel: z.enum(['all', 'important', 'off']),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0);

export const devLoginSchema = z.object({
  telegramId: z.number().int().positive(),
  firstName: z.string().min(1).max(64),
  username: z.string().min(1).max(64).optional(),
});

export const telegramAuthSchema = z.object({
  initData: z.string().min(1).max(8192),
});

export const friendRequestSchema = z.object({
  userId: idSchema,
});

export const createTripSchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    destination: z.string().trim().max(80),
    startDate: dateSchema,
    endDate: dateSchema,
    currency: currencySchema,
    budgetMinor: minorSchema.nullable().default(null),
    memberIds: z.array(idSchema).max(50).default([]),
  })
  .refine((value) => value.startDate <= value.endDate, { path: ['endDate'] });

export const updateTripSchema = z
  .object({
    version: z.number().int().positive(),
    title: z.string().trim().min(1).max(80).optional(),
    destination: z.string().trim().max(80).optional(),
    startDate: dateSchema.optional(),
    endDate: dateSchema.optional(),
    budgetMinor: minorSchema.nullable().optional(),
    status: z.enum(['open', 'completed', 'archived']).optional(),
  })
  .refine((value) => Object.keys(value).length > 1);

export const deleteTripSchema = z.object({
  confirmTitle: z.string(),
});

export const createTripInviteSchema = z.object({
  userId: idSchema.optional(),
});

const splitSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('equal'), participants: z.array(idSchema).min(1).max(50) }),
  z.object({ method: z.literal('selected'), participants: z.array(idSchema).min(1).max(50) }),
  z.object({
    method: z.literal('percent'),
    shares: z.array(z.object({ userId: idSchema, percentBp: z.number().int().min(0).max(10_000) })).min(1).max(50),
  }),
  z.object({
    method: z.literal('exact'),
    shares: z.array(z.object({ userId: idSchema, amountMinor: minorSchema })).min(1).max(50),
  }),
]);

export const expenseInputSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullable().default(null),
  category: z.enum(EXPENSE_CATEGORIES),
  amountMinor: positiveMinorSchema,
  paidBy: idSchema,
  split: splitSchema,
  expenseDate: dateSchema,
  expenseTime: timeSchema.nullable().default(null),
});
export type ExpenseInput = z.infer<typeof expenseInputSchema>;

export const updateExpenseSchema = expenseInputSchema.extend({
  version: z.number().int().positive(),
});

export const deleteExpenseSchema = z.object({
  version: z.number().int().positive(),
});

const offsetSchema = z.coerce.number().int().min(0).max(1_000_000).default(0);

export const expenseListQuerySchema = z.object({
  offset: offsetSchema,
  limit: z.coerce.number().int().min(1).max(50).default(30),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  category: z.enum(EXPENSE_CATEGORIES).optional(),
  paidBy: idSchema.optional(),
  participant: idSchema.optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(['date_desc', 'date_asc', 'amount_desc', 'amount_asc']).default('date_desc'),
  deleted: z.enum(['0', '1']).default('0'),
});
export type ExpenseListQuery = z.infer<typeof expenseListQuerySchema>;

export const pageQuerySchema = z.object({
  offset: offsetSchema,
  limit: z.coerce.number().int().min(1).max(50).default(30),
});

export const userSearchQuerySchema = z.object({
  q: z.string().trim().min(2).max(64),
});

export const createSettlementSchema = z
  .object({
    senderId: idSchema,
    receiverId: idSchema,
    amountMinor: positiveMinorSchema,
    settlementDate: dateSchema,
  })
  .refine((value) => value.senderId !== value.receiverId, { path: ['receiverId'] });
export type CreateSettlementInput = z.infer<typeof createSettlementSchema>;
