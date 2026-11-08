import { z } from "zod";

/** What a form's Server Action returns to useActionState. */
export type ActionState =
  | {
      error?: string;
      ok?: string;
      fieldErrors?: Record<string, string[] | undefined>;
      /** Submitted values, so a form can be refilled after a validation error. */
      values?: Record<string, string>;
    }
  | undefined;

export function formValues(formData: FormData, keys: string[]): Record<string, string> {
  return Object.fromEntries(keys.map((k) => [k, String(formData.get(k) ?? "")]));
}

export function invalid(error: z.ZodError, values?: Record<string, string>): ActionState {
  return { fieldErrors: z.flattenError(error).fieldErrors as Record<string, string[]>, values };
}

/** Blank strings become null; everything else is trimmed. */
export function optionalText(value: FormDataEntryValue | null): string | null {
  const s = String(value ?? "").trim();
  return s === "" ? null : s;
}
