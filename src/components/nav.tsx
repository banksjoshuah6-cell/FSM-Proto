"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "./icons";
import { cx } from "./ui";

export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
}

export function NavLinks({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  return (
    <nav className="space-y-0.5">
      {items.map((item) => {
        const active = pathname === item.href || pathname.startsWith(item.href + "/");
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            // Close the mobile menu after choosing a page.
            onClick={(e) => e.currentTarget.closest("details")?.removeAttribute("open")}
            className={cx(
              "flex items-center gap-2.5 rounded-md px-3 py-2 text-[13.5px]",
              active ? "bg-chrome-text/10 font-semibold text-chrome-text" : "text-chrome-dim hover:bg-chrome-text/5 hover:text-chrome-text",
            )}
          >
            <Icon name={item.icon} />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
