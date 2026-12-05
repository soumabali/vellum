import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ICONS, type IconName } from "./icons.gen";
import { useTheme, type ThemePref } from "../theme/theme";

/** Lucide icon (static, trusted markup generated at build time). Decorative unless `label` is given. */
export function Icon({ name, size = 18, label, className = "" }: { name: IconName; size?: number; label?: string; className?: string }) {
  return (
    <svg className={`icon ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden={label ? undefined : true} role={label ? "img" : undefined} aria-label={label}
      focusable="false" dangerouslySetInnerHTML={{ __html: ICONS[name] }} />
  );
}

/** The kit's folded-V mark (assets/mark.svg), inline so it stays crisp at any size. */
export function Mark({ size = 24, title }: { size?: number; title?: string }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 64 64" role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <path d="M4 9H18L32 43H21Z" fill="#F5C518" /><path d="M60 9H46L27 43L33 55Z" fill="#F5C518" /><path d="M43 9H34L27 25L32 37Z" fill="#C99408" />
    </svg>
  );
}

/** The kit's wordmark (assets/logo-dark.svg / logo-light.svg). Inline so the live text uses the self-hosted Space Grotesk. */
export function Logo({ height = 24, tone }: { height?: number; tone?: "dark" | "light" }) {
  const { theme } = useTheme();
  const fill = (tone ?? theme) === "dark" ? "#EDEDEF" : "#18181B";
  return (
    <svg className="logo" height={height} viewBox="0 0 260 64" role="img" aria-label="Vellum">
      <g><path d="M4 9H18L32 43H21Z" fill="#F5C518" /><path d="M60 9H46L27 43L33 55Z" fill="#F5C518" /><path d="M43 9H34L27 25L32 37Z" fill="#C99408" /></g>
      <text x="76" y="46" fontFamily="'Space Grotesk', Arial, sans-serif" fontSize="43" fontWeight="600" fill={fill}>Vellum</text>
    </svg>
  );
}

/** Modal dialog on the native <dialog>: inert background, Escape closes, focus returns to the opener. */
export function Dialog({ title, onClose, children, wide, onSubmit, describedBy }: {
  title: string; onClose: () => void; children: ReactNode; wide?: boolean; onSubmit?: (e: React.FormEvent) => void; describedBy?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => { if (d.open) d.close(); opener?.focus?.(); };
  }, []);
  const Body = onSubmit ? "form" : "div";
  return (
    <dialog ref={ref} className={`dialog${wide ? " wide" : ""}`} aria-labelledby={`${id}-t`} aria-describedby={describedBy}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}>
      <Body className="dialog-body" onSubmit={onSubmit}>
        <div className="dialog-head"><h2 id={`${id}-t`}>{title}</h2>
          <button type="button" className="btn icon ghost" onClick={onClose} aria-label="Close dialog"><Icon name="x" /></button></div>
        {children}
      </Body>
    </dialog>
  );
}

export const STATUS_META: Record<string, { label: string; icon: IconName }> = {
  draft: { label: "Draft", icon: "square-pen" }, public: { label: "Public", icon: "link" },
  password: { label: "Password", icon: "lock" }, deleted: { label: "In trash", icon: "trash-2" },
};
/** Status is always text + icon, never colour alone. */
export function StatusPill({ status }: { status: string }) {
  const m = STATUS_META[status] ?? { label: status, icon: "info" as IconName };
  return <span className={`status ${status}`}><Icon name={m.icon} size={12} />{m.label}</span>;
}

export function ThemeControl({ variant = "select" }: { variant?: "select" | "radios" }) {
  const { pref, setPref } = useTheme();
  const opts: [ThemePref, string, IconName][] = [["dark", "Dark", "moon"], ["light", "Light", "sun"], ["system", "System", "monitor"]];
  if (variant === "select") {
    return (
      <label className="theme-select" title="Theme">
        <Icon name={pref === "light" ? "sun" : pref === "dark" ? "moon" : "monitor"} size={16} />
        <span className="sr-only">Theme</span>
        <select value={pref} onChange={(e) => setPref(e.target.value as ThemePref)}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </label>
    );
  }
  return (
    <fieldset className="segmented" role="radiogroup" aria-label="Theme">
      {opts.map(([v, l, ic]) => (
        <label key={v} className={pref === v ? "on" : ""}><input type="radio" name="theme" value={v} checked={pref === v} onChange={() => setPref(v)} /><Icon name={ic} size={16} />{l}</label>
      ))}
    </fieldset>
  );
}

/** Polite status toast. Errors use role=alert. */
export function useToast() {
  const [t, setT] = useState<{ msg: string; kind: "ok" | "error" } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flash = (msg: string, kind: "ok" | "error" = "ok") => { setT({ msg, kind }); clearTimeout(timer.current); timer.current = setTimeout(() => setT(null), kind === "error" ? 6000 : 2600); };
  const node = (
    <div className="toast-region" aria-live="polite">
      {t && <div className={`toast ${t.kind}`} role={t.kind === "error" ? "alert" : "status"}><Icon name={t.kind === "error" ? "circle-alert" : "circle-check"} size={16} />{t.msg}
        <button className="btn icon ghost sm" onClick={() => setT(null)} aria-label="Dismiss"><Icon name="x" size={14} /></button></div>}
    </div>
  );
  return { flash, node };
}

export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return <div className="empty"><span className="empty-icon"><Icon name={icon} size={20} /></span><h3>{title}</h3>{children}</div>;
}
