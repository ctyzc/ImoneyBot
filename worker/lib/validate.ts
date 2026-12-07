import type { Context } from 'hono';
import type { z } from 'zod';
import { errors } from '../errors';

export async function readJson<S extends z.ZodType>(c: Context, schema: S): Promise<{ data: z.output<S>; raw: string }> {
  const raw = await c.req.text();
  let parsed: unknown;
  try {
    parsed = raw === '' ? {} : JSON.parse(raw);
  } catch {
    throw errors.validation();
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw errors.validation(result.error.issues.map((issue) => ({ path: issue.path.join('.'), code: issue.code })));
  }
  return { data: result.data, raw };
}

export function readQuery<S extends z.ZodType>(c: Context, schema: S): z.output<S> {
  const result = schema.safeParse(c.req.query());
  if (!result.success) {
    throw errors.validation(result.error.issues.map((issue) => ({ path: issue.path.join('.'), code: issue.code })));
  }
  return result.data;
}
