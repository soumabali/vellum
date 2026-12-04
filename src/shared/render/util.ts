export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Escaped text with tiny inline emphasis: **strong** and *highlight* (accent). */
export const rich = (s: unknown) =>
  esc(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, '<em class="hl">$1</em>')
    .replace(/\n/g, "<br>");

export const plain = (s: unknown) => String(s ?? "").replace(/\*\*?(.+?)\*\*?/g, "$1");

export function safeUrl(u: string | undefined | null): string | null {
  if (!u) return null;
  if (u.startsWith("/media/") || u.startsWith("/fonts/")) return u;
  try {
    const url = new URL(u);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export const fmtNum = (n: number) => {
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n / 1e9).toFixed(abs >= 1e10 ? 0 : 1).replace(/\.0$/, "") + "B";
  if (abs >= 1e6) return (n / 1e6).toFixed(abs >= 1e7 ? 0 : 1).replace(/\.0$/, "") + "M";
  if (abs >= 1e4) return (n / 1e3).toFixed(0) + "K";
  return Number.isInteger(n) ? n.toLocaleString("en-US") : n.toFixed(1);
};
