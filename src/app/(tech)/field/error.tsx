"use client";

/** Next 16 passes `retry`, not `reset`. */
export default function FieldError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div className="card mt-10 text-center">
      <h1 className="text-lg font-semibold tracking-tight">Something went wrong</h1>
      <p className="mt-2 text-sm text-ink-soft">
        {process.env.NODE_ENV === "development" ? error.message : "Nothing you recorded has been lost."}
      </p>
      <button type="button" onClick={() => retry()} className="btn btn-primary mt-4 min-h-[48px] w-full">
        Try again
      </button>
    </div>
  );
}
