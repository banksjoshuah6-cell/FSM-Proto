import { z } from "zod";
import { isIsoDate } from "@/lib/domain/dates";
import { parseMoneyToCents } from "@/lib/domain/money";

// Field schemas for form input. Forms send strings; these turn them into
// cents, dates, and numbers with friendly error messages.

const moneyMessage = "Enter a dollar amount, like 1250 or 1,250.00.";

export const optionalMoney = z
  .string()
  .trim()
  .optional()
  .refine((v) => !v || (parseMoneyToCents(v) ?? -1) >= 0, moneyMessage)
  .transform((v) => (v ? parseMoneyToCents(v) : null));

export const requiredMoney = z
  .string({ error: "Required." })
  .trim()
  .min(1, "Required.")
  .refine((v) => (parseMoneyToCents(v) ?? -1) >= 0, moneyMessage)
  .transform((v) => parseMoneyToCents(v) as number);

export const optionalDate = z
  .string()
  .trim()
  .optional()
  .refine((v) => !v || isIsoDate(v), "Enter a valid date.")
  .transform((v) => v || null);

export const requiredDate = z.string({ error: "Required." }).trim().refine(isIsoDate, "Enter a valid date.");

export const optionalWholeNumber = z
  .string()
  .trim()
  .optional()
  .refine((v) => !v || /^\d{1,3}$/.test(v), "Enter a whole number.")
  .transform((v) => (v ? Number(v) : null));

export const text = (max = 200) => z.string().trim().max(max).optional().transform((v) => v ?? "");

/** FormData as a plain object of its text fields (file fields are dropped). */
export function fields(formData: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of formData.entries()) if (typeof value === "string") out[key] = value;
  return out;
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
