import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type Common = { variant?: ButtonVariant; size?: "md" | "sm"; children: ReactNode };
const classes = (variant: ButtonVariant, size: "md" | "sm", extra?: string) =>
  ["k-btn", `k-btn--${variant}`, size === "sm" ? "k-btn--sm" : "", extra ?? ""].filter(Boolean).join(" ");

/**
 * One button for the whole Hub. Defaults to type="button" so a secondary action
 * inside a form never submits it by accident; pass type="submit" explicitly.
 * Rule: at most one primary button per view or dialog.
 */
export function Button({ variant = "secondary", size = "md", className, type = "button", ...props }: Common & Omit<ComponentProps<"button">, "children">) {
  return <button {...props} type={type} className={classes(variant, size, className)} />;
}

export function ButtonLink({ variant = "secondary", size = "md", className, ...props }: Common & Omit<ComponentProps<typeof Link>, "children">) {
  return <Link {...props} className={classes(variant, size, className)} />;
}
