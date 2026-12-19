"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { currentNavigationItem, t, type NavItem } from "@khidi/i18n";
import { HubIcon } from "./hub-icon.tsx";

export function WorkspaceBar({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const current = currentNavigationItem(items, pathname);
  const label = current?.labelKa ?? (pathname.startsWith("/account") ? t("passkey.security_title") : t("ui.workspace"));
  return <div className="hub-workspace-bar">
    <nav aria-label={t("ui.navigation")}><Link href="/"><HubIcon name="overview" /><span>{t("ui.back_overview")}</span></Link>
      {pathname !== "/" ? <><HubIcon name="chevron" /><span>{label}</span></> : null}
    </nav>
  </div>;
}
