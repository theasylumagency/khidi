import Link from "next/link";

/** Link-based tabs (segmented control): each tab is a URL, so the server renders the selected view. */
export function LinkTabs({ label, items, current }: { label: string; items: { key: string; href: string; label: string }[]; current: string }) {
  return <nav className="k-segmented" aria-label={label}>
    {items.map((item) => <Link key={item.key} href={item.href} aria-current={item.key === current ? "page" : undefined}>{item.label}</Link>)}
  </nav>;
}
