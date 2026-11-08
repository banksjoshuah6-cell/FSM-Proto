"use client";

import { useActionState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import type { ActionState } from "@/lib/action-state";
import { COMMENT_VISIBILITIES, COMMENT_VISIBILITY_LABEL } from "@/lib/domain/timeline";

/**
 * Posting to the job's timeline.
 *
 * Visibility is a deliberate choice every time rather than a remembered default:
 * the difference between "office only" and "the customer can read this" is
 * large enough that it should not be something you set once and forget.
 */
export function CommentForm({ action }: { action: (prev: ActionState, formData: FormData) => Promise<ActionState> }) {
  const [state, formAction] = useActionState(action, undefined);
  // React resets the form after the action runs, which is right on success (the
  // next comment starts empty) and wrong on failure (the text is gone). The
  // action hands back what was typed so it can be put back for the second try.
  const typed = state?.ok ? undefined : state?.values;

  return (
    <form action={formAction} className="space-y-2">
      <FormMessage state={state} />
      <textarea
        name="body"
        rows={3}
        required
        className="input"
        placeholder="Anything the next person working this job should know"
        aria-label="Comment"
        defaultValue={typed?.body ?? ""}
      />
      <div className="flex flex-wrap items-end gap-2">
        <label className="label mb-0 flex-1" htmlFor="comment-visibility">
          Who can read this
          <select id="comment-visibility" name="visibility" className="input mt-1" defaultValue={typed?.visibility ?? "office"}>
            {COMMENT_VISIBILITIES.map((v) => (
              <option key={v} value={v}>
                {COMMENT_VISIBILITY_LABEL[v]}
              </option>
            ))}
          </select>
        </label>
        <SubmitButton pendingText="Posting…">Post comment</SubmitButton>
      </div>
    </form>
  );
}
