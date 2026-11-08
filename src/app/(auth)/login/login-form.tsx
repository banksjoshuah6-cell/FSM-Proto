"use client";

import { useActionState } from "react";
import { FormMessage } from "@/components/forms";
import { Field } from "@/components/ui";
import { signIn } from "../actions";

export function LoginForm({ next }: { next?: string }) {
  const [state, action, pending] = useActionState(signIn, undefined);

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="next" value={next ?? ""} />
      <FormMessage state={state} />
      <Field label="Work email" htmlFor="email" errors={state?.fieldErrors?.email}>
        <input id="email" name="email" type="email" autoComplete="email" required className="input" defaultValue={state?.values?.email} />
      </Field>
      <Field label="Password" htmlFor="password" errors={state?.fieldErrors?.password}>
        <input id="password" name="password" type="password" autoComplete="current-password" required className="input" />
      </Field>
      <button type="submit" disabled={pending} className="btn btn-primary w-full">
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
