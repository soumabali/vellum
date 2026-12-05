import type { PresentationDocument, Slide } from "./document";
import type { Block } from "./freeform";

/**
 * Keyword -> featured icon id (English + Indonesian). Used at render time to give a card / list item / column that
 * has no icon a relevant one, so decks never look like plain text. Only attaches on a real keyword match.
 */
const WORDS: [string, string][] = [
  ["budget|spend|spending|cost|biaya|anggaran|cash|price|harga|pricing|saving|margin|profit|labor cost|wage|salary|gaji|upah", "coins"],
  ["geo|geospatial|map|location|lokasi|spatial|region|local|peta", "map-pin"],
  ["cyber|security|secure|keamanan|protect|safe|risk|compliance|privacy", "shield-check"],
  ["revenue|sales|growth|grow|increase|expand|expansion|scale|tumbuh|pertumbuhan|naik|rising|trend", "trend-up"],
  ["decline|decrease|drop|loss|turun|shrink|pressure|slowing|slow", "trend-down"],
  ["demand|market|customer|client|buyer|pasar|pelanggan|klien|user needs?", "storefront"],
  ["ai|automation|automate|otomasi|machine|model|llm|robot|intelligen", "robot"],
  ["team|people|everyone|collaborat|communicat|together|tim|orang|culture|budaya|stakeholder|talent|hire|hiring|engineer|developer|headcount", "users-three"],
  ["own|ownership|responsib|accountab|tanggung|outcome|result|hasil|deliver", "target"],
  ["idea|ideas|think|creative|innovat|opportunit|peluang|ide|insight|learn|adapt|curious", "lightbulb"],
  ["code|software|engineering|platform|api|tech|technology|teknologi|system|sistem|architecture", "code"],
  ["data|database|analytics|analysis|report|metric|kpi|dashboard", "chart-bar"],
  ["cloud|infrastructure|devops|hosting|server", "cloud"],
  ["office|workplace|on-?site|remote|home|wfh|wfo|kantor|building|company|perusahaan|organization|organisasi", "buildings"],
  ["time|timeline|schedule|deadline|waktu|speed|fast|cepat|quick|hour|jam", "clock"],
  ["goal|vision|strategy|direction|arah|strategi|visi|mission|misi|focus|priorit", "compass"],
  ["launch|start|new|baru|ship|release|mvp|kickoff", "rocket"],
  ["quality|kualitas|best|excellen|award|win|trophy|juara|top", "trophy"],
  ["partner|partnership|agreement|deal|contract|kontrak|kerja sama|alliance|handshake", "handshake"],
  ["train|education|course|school|learn|mentor|coach|skill|capabilit|knowledge|pelatihan|belajar|kemampuan", "graduation-cap"],
  ["finance|invest|bank|keuangan|pajak|tax|payment|bayar|invoice", "bank"],
  ["health|medical|care|kesehatan|wellbeing|wellness", "heartbeat"],
  ["energy|power|energi|listrik|electric|solar|battery", "lightning"],
  ["global|world|international|export|dunia|global|indonesia|asia|country|nasional", "globe"],
  ["plan|roadmap|checklist|process|workflow|step|langkah|proses", "list-checks"],
  ["connect|integrat|network|link|ecosystem|share|jaringan", "share-network"],
  ["mobile|app|aplikasi|phone|ios|android", "device-mobile"],
  ["design|brand|ux|ui|creative|visual|desain", "palette"],
  ["support|help|service|layanan|bantu|assist|consult", "hand-heart"],
  ["email|message|chat|pesan|announce|marketing|campaign|promo", "megaphone"],
  ["law|legal|policy|kebijakan|aturan|rule|regulat|governance|hukum", "scales"],
  ["environment|green|sustain|climate|lingkungan|eco", "leaf"],
  ["warning|issue|problem|masalah|threat|ancaman|challenge|tantangan|bottleneck", "warning"],
  ["search|research|discover|explor|investigat|riset|cari", "magnifying-glass"],
  ["product|produk|package|deliver|logistic|supply|shipment", "package"],
];
/** Words of 5+ letters match as prefixes ("cyber" -> "cybersecurity"); shorter ones only as whole words. */
const RULES: [RegExp, string][] = WORDS.map(([list, id]) => {
  const alts = list.split("|").map((w) => w.trim()).filter(Boolean).map((w) => (w.length >= 5 ? `${w.replace(/[-]/g, "[- ]?")}` : `${w}\\b`));
  return [new RegExp(`(?:^|[^a-z])(?:${alts.join("|")})`, "i"), id] as [RegExp, string];
});


export function iconFor(text: string | undefined, detail?: string): string | undefined {
  const head = (text ?? "").trim();
  if (!head) return undefined;
  for (const [re, id] of RULES) if (re.test(head)) return id;
  if (detail) for (const [re, id] of RULES) if (re.test(detail)) return id;
  return undefined;
}

type Item = { text?: string; detail?: string; icon?: string; title?: string; body?: string };
function fill<T extends Item>(items: T[] | undefined, key: "text" | "title" = "text"): T[] | undefined {
  if (!items?.length) return items;
  let changed = false;
  const used = new Map<string, number>();
  const out = items.map((it) => {
    if (it.icon) return it;
    const id = iconFor((it as Record<string, string | undefined>)[key], it.detail ?? it.body);
    if (!id || (used.get(id) ?? 0) >= 2) return it;
    used.set(id, (used.get(id) ?? 0) + 1);
    changed = true;
    return { ...it, icon: id };
  });
  return changed ? out : items;
}

const NUMBERED = new Set(["timeline", "agenda"]);

function slideIcons(s: Slide): Slide {
  if (NUMBERED.has(s.layout)) return s;
  let n = s;
  if (s.bullets?.length && (s.layout === "content" || s.layout === "two_column")) {
    const b = fill(s.bullets); if (b !== s.bullets) n = { ...n, bullets: b };
  }
  if (s.columns?.length) {
    const c = fill(s.columns as Item[], "title"); if (c !== s.columns) n = { ...n, columns: c as Slide["columns"] };
  }
  if (s.stats?.length) {
    const st = s.stats.map((x) => (x.icon ? x : { ...x, icon: iconFor(x.label, x.detail) }));
    n = { ...n, stats: st as Slide["stats"] };
  }
  if (s.blocks?.length) {
    let changed = false;
    const blocks = s.blocks.map((b): Block => {
      if (b.type === "card" && b.blocks?.length && b.blocks.length <= 3 && (b.h ?? 0) >= 3 && (b.w ?? 0) >= 3 && b.direction !== "row") {
        const kids = b.blocks as Block[];
        const first = kids.find((k) => k.type === "heading" || k.type === "text");
        const busy = kids.some((k) => ["icon", "image", "chart", "meter", "diagram", "stat", "list", "steps", "shape"].includes(k.type as string));
        const id = first && !busy ? iconFor(first.text, kids.find((k) => k !== first && k.type === "text")?.text) : undefined;
        if (id) { changed = true; return { ...b, blocks: [{ type: "icon", icon: id, variant: "chip", size: "l" } as Block, ...kids] as Block["blocks"] }; }
      }
      if ((b.type === "list" || b.type === "steps") && b.items?.length) {
        if (b.type === "steps") return b;
        const it = fill(b.items as Item[]); if (it !== b.items) { changed = true; return { ...b, items: it as Block["items"] }; }
      }
      return b;
    });
    if (changed) n = { ...n, blocks };
  }
  return n;
}

/** Document with auto-attached icons; never mutates the stored document. */
export function withAutoIcons(doc: PresentationDocument): PresentationDocument {
  let changed = false;
  const slides = doc.slides.map((s) => { const n = slideIcons(s); if (n !== s) changed = true; return n; });
  return changed ? { ...doc, slides } : doc;
}
