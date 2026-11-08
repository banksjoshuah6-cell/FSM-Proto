"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "@/components/icons";
import { cx } from "@/components/ui";

// Two tabs, because the phone deliberately shows one day. A schedule tab would
// only ever repeat what is already on the Today screen.
const ITEMS: { href: string; label: string; icon: IconName }[] = [
  { href: "/field", label: "Today", icon: "clipboard" },
  { href: "/field/me", label: "Me", icon: "user" },
];

/**
 * Fixed bottom navigation, thumb-first. Padded for the home indicator so the
 * last row of a list is never hidden behind it, and every target is at least
 * 44px tall because this gets used in gloves.
 */
export function BottomNav() {
  const pathname = usePathname();

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]"
      aria-label="Field app"
    >
      <ul className="mx-auto flex max-w-lg">
        {ITEMS.map((item) => {
          const active = item.href === "/field" ? pathname === "/field" : pathname.startsWith(item.href);
          return (
            <li key={item.href} className="flex-1">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "flex min-h-[52px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium",
                  active ? "text-brand" : "text-ink-soft",
                )}
              >
                <Icon name={item.icon} size={20} />
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
