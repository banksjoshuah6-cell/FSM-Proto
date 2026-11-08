"use client";

export default function AppError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div className="card mx-auto mt-10 max-w-lg text-center">
      <h1 className="text-xl font-semibold tracking-tight">Something went wrong</h1>
      <p className="mt-2 text-sm text-ink-soft">
        {process.env.NODE_ENV === "development" ? error.message : "The page couldn't finish loading. Your data hasn't been changed."}
      </p>
      {error.digest && <p className="mt-1 text-xs text-ink-faint">Reference: {error.digest}</p>}
      <button type="button" onClick={() => retry()} className="btn btn-primary mt-5">
        Try again
      </button>
    </div>
  );
}
