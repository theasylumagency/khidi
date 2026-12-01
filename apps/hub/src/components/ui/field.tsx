import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

/** Label above the control, optional hint and error below. The label wraps the control. */
export function Field({ label, hint, error, children, grow }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; grow?: boolean }) {
  return <label className="k-field" style={grow ? { flex: "1 1 16rem" } : undefined}>
    <span>{label}</span>
    {children}
    {hint ? <span className="k-hint">{hint}</span> : null}
    {error ? <span className="k-error" role="alert">{error}</span> : null}
  </label>;
}
export function TextInput({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={["k-input", className].filter(Boolean).join(" ")} />;
}
export function NumberInput({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input inputMode="numeric" {...props} className={["k-input k-input--num", className].filter(Boolean).join(" ")} />;
}
export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={["k-select", className].filter(Boolean).join(" ")} />;
}
export function TextArea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={["k-input", className].filter(Boolean).join(" ")} />;
}
