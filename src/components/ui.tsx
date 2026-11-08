import Link from "next/link";
import type { ReactNode } from "react";
import type { Tone } from "@/lib/domain/health";

export type BadgeTone = Tone | "blue" | "gray";

const BADGE: Record<BadgeTone, string> = {
  green: "bg-ok-pale text-ok",
  amber: "bg-warn-pale text-warn",
  red: "bg-bad-pale text-bad",
  blue: "bg-brand-pale text-brand-deep",
  gray: "bg-paper text-ink-soft border border-line",
};

/**
 * The status chip the technician app uses.
 *
 * Exported rather than copied: the same five lines existed byte-identically in
 * both field screens, so every colour decision in a re-skin had to be made
 * twice and the two could drift apart without anyone noticing.
 */
export const TONE_CHIP: Record<BadgeTone, string> = {
  green: "bg-ok-pale text-ok",
  amber: "bg-warn-pale text-warn",
  red: "bg-bad-pale text-bad",
  blue: "bg-brand-pale text-brand-deep",
  gray: "bg-paper text-ink-soft",
};

const VALUE_TONE: Record<BadgeTone, string> = {
  green: "text-ok",
  amber: "text-warn",
  red: "text-bad",
  blue: "text-brand-deep",
  gray: "text-ink",
};

export function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-soft">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ children, className, title, actions }: { children: ReactNode; className?: string; title?: string; actions?: ReactNode }) {
  return (
    <section className={cx("card", className)}>
      {(title || actions) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          {title && <h2 className="text-sm font-semibold text-ink">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Kpi({ label, value, sub, tone = "gray" }: { label: string; value: ReactNode; sub?: ReactNode; tone?: BadgeTone }) {
  return (
    <div className="card">
      <div className="text-xs text-ink-soft">{label}</div>
      <div className={cx("mt-2 font-mono text-2xl tabular-nums", VALUE_TONE[tone])}>{value}</div>
      {sub && <div className="mt-1 text-xs text-ink-soft">{sub}</div>}
    </div>
  );
}

export function Badge({ tone = "gray", children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium", BADGE[tone])}>
      {children}
    </span>
  );
}

export function HealthBadge({ score, label, tone }: { score: number; label: string; tone: Tone }) {
  return (
    <Badge tone={tone}>
      {score} · {label}
    </Badge>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="card text-center">
      <p className="font-medium text-ink">{title}</p>
      {children && <div className="mt-2 text-sm text-ink-soft">{children}</div>}
    </div>
  );
}

export function Field({
  label,
  htmlFor,
  hint,
  errors,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  errors?: string[];
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="label">
        {label}
      </label>
      {children}
      {hint && !errors?.length && <p className="mt-1 text-xs text-ink-soft">{hint}</p>}
      {errors?.map((e) => (
        <p key={e} className="mt-1 text-xs text-bad">
          {e}
        </p>
      ))}
    </div>
  );
}

export function ButtonLink({ href, children, variant = "secondary" }: { href: string; children: ReactNode; variant?: "primary" | "secondary" }) {
  return (
    <Link href={href} className={cx("btn", variant === "primary" ? "btn-primary" : "btn-secondary")}>
      {children}
    </Link>
  );
}

export function Notice({ tone = "blue", children }: { tone?: BadgeTone; children: ReactNode }) {
  return <div className={cx("rounded-md px-3 py-2 text-sm", BADGE[tone])}>{children}</div>;
}
