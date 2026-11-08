"use client";

import { useTransition } from "react";
import type { CommentVisibility } from "@/db/schema";
import { COMMENT_VISIBILITIES, COMMENT_VISIBILITY_CHIP } from "@/lib/domain/timeline";

/**
 * The office changing who may read a comment after it was posted.
 *
 * A select rather than three buttons because the choice is one ordered setting,
 * and the chip it replaces reads the same way: pick the widest audience and
 * everyone narrower gets it too.
 */
export function CommentVisibilityControl({
  commentId,
  value,
  action,
}: {
  commentId: string;
  value: CommentVisibility;
  action: (commentId: string, visibility: CommentVisibility) => Promise<void>;
}) {
  const [pending, startTransition] = useTransition();

  return (
    <select
      value={value}
      disabled={pending}
      aria-label="Audience for this comment"
      onChange={(event) => {
        const next = event.target.value as CommentVisibility;
        startTransition(() => action(commentId, next));
      }}
      className="chip ml-auto cursor-pointer appearance-none border-0 pr-4 disabled:opacity-60"
    >
      {COMMENT_VISIBILITIES.map((v) => (
        <option key={v} value={v}>
          {COMMENT_VISIBILITY_CHIP[v]}
        </option>
      ))}
    </select>
  );
}
