import { createContext, useCallback, useContext, useEffect, useState } from "react";

export type Role = "admin" | "principal" | "teacher" | "finance" | "parent";
export type User = { id: number; email: string; name: string; role: Role };
export type Level = "read" | "write";
export type Perms = Record<string, Record<Level, Role[]>>;
export type ClassRow = { id: number; name: string; grade: string; stream: string; classTeacher: string | null; classTeacherId: number | null; studentCount: number };
export type Subject = { id: number; code: string; name: string };

export type Ctx = {
  user: User;
  perms: Perms;
  can: (module: string, level?: Level) => boolean;
  api: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;
  notify: (message: string) => void;
  fail: (reason: unknown) => void;
};

export const AppContext = createContext<Ctx | null>(null);
export function useApp(): Ctx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("AppContext is missing");
  return ctx;
}

export const currency = import.meta.env.VITE_CURRENCY || "KES";

export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function money(cents: number) {
  return new Intl.NumberFormat("en", { style: "currency", currency, maximumFractionDigits: 0 }).format((cents || 0) / 100);
}
export function dateLabel(date?: string | null) {
  if (!date) return "—";
  return new Date(`${String(date).slice(0, 10)}T00:00:00`).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" });
}
export function dateTimeLabel(value?: string | null) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
export const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export async function request<T>(path: string, token: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: init?.method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "The request could not be completed.");
  return result as T;
}

/** Loads data when the page opens and whenever `deps` change; call reload() after saving. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const { fail } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(async () => {
    setLoading(true);
    try { setData(await fn()); } catch (reason) { fail(reason); } finally { setLoading(false); }
  }, deps);
  useEffect(() => { void run(); }, [run]);
  return { data, loading, reload: run };
}

/* ---------- CSV + printing ---------- */
export function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => {
    const text = v === null || v === undefined ? "" : String(v);
    const safe = /^[=+\-@]/.test(text) ? `'${text}` : text; // stop spreadsheet formula injection
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const csv = [headers, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

export const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

export function printHtml(title: string, body: string) {
  const w = window.open("", "_blank");
  if (!w) { alert("Allow pop-ups for this site to print."); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font-family:"Segoe UI",Arial,sans-serif;color:#1d2939;margin:28px;font-size:13px}
    h1{font-size:20px;margin:0}h2{font-size:15px;margin:18px 0 6px}small,.muted{color:#667085}
    table{width:100%;border-collapse:collapse;margin-top:8px}th,td{border:1px solid #d0d5dd;padding:6px 8px;text-align:left}
    th{background:#f2f4f7;font-size:11px;text-transform:uppercase;letter-spacing:.4px}
    .right{text-align:right}.head{border-bottom:2px solid #075ef5;padding-bottom:10px;margin-bottom:14px}
    .card{page-break-after:always;padding-bottom:12px}.card:last-child{page-break-after:auto}
    .sig{margin-top:34px;display:flex;gap:40px}.sig div{flex:1;border-top:1px solid #98a2b3;padding-top:4px;font-size:11px;color:#667085}
    @media print{body{margin:12mm}}
  </style></head><body>${body}<script>window.onload=function(){setTimeout(function(){window.print()},250)}</script></body></html>`);
  w.document.close();
}

export type ReceiptData = {
  receiptNo: string; amountCents: number; paidOn: string; method: string; reference: string; description: string;
  admissionNo: string; firstName: string; lastName: string; className: string; guardianName: string;
  receivedBy: string; school: string; invoiceBalanceCents: number; studentBalanceCents: number;
};
export function printReceipt(r: ReceiptData) {
  printHtml(`Receipt ${r.receiptNo}`, `
    <div class="head"><h1>${esc(r.school)}</h1><small>Official fee receipt</small></div>
    <table><tr><th>Receipt no.</th><td>${esc(r.receiptNo)}</td><th>Date</th><td>${esc(dateLabel(r.paidOn))}</td></tr>
    <tr><th>Student</th><td>${esc(r.firstName)} ${esc(r.lastName)} (${esc(r.admissionNo)})</td><th>Class</th><td>${esc(r.className)}</td></tr>
    <tr><th>Received from</th><td>${esc(r.guardianName)}</td><th>Method</th><td>${esc(r.method)} ${r.reference ? `· ${esc(r.reference)}` : ""}</td></tr>
    <tr><th>For</th><td colspan="3">${esc(r.description)}</td></tr>
    <tr><th>Amount received</th><td colspan="3"><strong>${esc(money(r.amountCents))}</strong></td></tr>
    <tr><th>Invoice balance</th><td>${esc(money(r.invoiceBalanceCents))}</td><th>Total balance</th><td>${esc(money(r.studentBalanceCents))}</td></tr></table>
    <div class="sig"><div>Received by: ${esc(r.receivedBy)}</div><div>Stamp</div></div>`);
}

export type ReportCard = {
  school: string; exam: { name: string; term: string; year: number };
  student: { admissionNo: string; firstName: string; lastName: string; className: string };
  subjects: { subject: string; score: number; outOf: number; percent: number; level: string; label: string; points: number }[];
  totalPoints: number; meanPercent: number; overallLevel: string | null; overallLabel: string | null;
  position: number | null; classSize: number; remarks: { teacherRemark: string; principalRemark: string };
  scale: { level: string; label: string; minPct: number; maxPct: number; points: number }[];
};
export function reportCardHtml(c: ReportCard) {
  return `<div class="card">
    <div class="head"><h1>${esc(c.school)}</h1><small>Learner progress report — ${esc(c.exam.name)}, ${esc(c.exam.term)} ${esc(c.exam.year)}</small></div>
    <p><strong>${esc(c.student.firstName)} ${esc(c.student.lastName)}</strong> · Adm. ${esc(c.student.admissionNo)} · ${esc(c.student.className)}</p>
    <table><tr><th>Learning area</th><th class="right">Score</th><th class="right">%</th><th>Level</th><th class="right">Points</th></tr>
    ${c.subjects.map((s) => `<tr><td>${esc(s.subject)}</td><td class="right">${esc(s.score)}/${esc(s.outOf)}</td><td class="right">${esc(s.percent)}</td><td>${esc(s.level)} · ${esc(s.label)}</td><td class="right">${esc(s.points)}</td></tr>`).join("")}
    <tr><th>Overall</th><th class="right"></th><th class="right">${esc(c.meanPercent)}</th><th>${esc(c.overallLevel ?? "")} ${esc(c.overallLabel ?? "")}</th><th class="right">${esc(c.totalPoints)}</th></tr></table>
    <p>Class position: <strong>${c.position ?? "—"}</strong> of ${esc(c.classSize)}</p>
    <h2>Class teacher's remarks</h2><p>${esc(c.remarks.teacherRemark) || "&nbsp;"}</p>
    <h2>Head teacher's remarks</h2><p>${esc(c.remarks.principalRemark) || "&nbsp;"}</p>
    <p class="muted">Levels: ${c.scale.map((b) => `${esc(b.level)} ${b.minPct}-${b.maxPct}%`).join(" · ")}</p>
    <div class="sig"><div>Class teacher</div><div>Head teacher</div><div>Parent / guardian</div></div></div>`;
}
