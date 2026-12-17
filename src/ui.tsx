import { useState, type ChangeEvent, type ReactNode } from "react";
import { downloadCsv, dateLabel, money } from "./api";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="form-field"><span>{label}</span>{children}</label>;
}

export function Modal({ title, subtitle, onClose, children, wide }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className={`modal-card ${wide ? "modal-wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button className="modal-close" onClick={onClose} aria-label="Close dialog">×</button></div>
      {children}
    </section></div>;
}

export function StatCard({ label, value, detail, icon, tone }: { label: string; value: string; detail?: string; icon: string; tone: "blue" | "green" | "purple" | "amber" }) {
  return <article className="stat-card"><div className={`stat-icon ${tone}`}>{icon}</div><p className="stat-label">{label}</p><div className="stat-value">{value}</div><p className="stat-detail">{detail ?? "\u00a0"}</p></article>;
}

export function Panel({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="panel list-panel mod-panel">
    <div className="list-toolbar"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><div className="toolbar-actions">{actions}</div></div>
    {children}
  </section>;
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: readonly T[]; value: T; onChange: (tab: T) => void }) {
  return <div className="tabs" role="tablist">{tabs.map((t) => <button key={t} role="tab" aria-selected={t === value} className={`tab ${t === value ? "active" : ""}`} onClick={() => onChange(t)}>{t}</button>)}</div>;
}

export type Col<T> = { header: string; cell: (row: T) => ReactNode; right?: boolean };
export function DataTable<T>({ rows, cols, empty = "Nothing to show yet.", rowKey }: { rows: T[]; cols: Col<T>[]; empty?: string; rowKey: (row: T) => string | number }) {
  if (!rows.length) return <div className="table-empty">{empty}</div>;
  return <div className="table-wrap"><table><thead><tr>{cols.map((c) => <th key={c.header} className={c.right ? "num" : ""}>{c.header.toUpperCase()}</th>)}</tr></thead>
    <tbody>{rows.map((r) => <tr key={rowKey(r)}>{cols.map((c) => <td key={c.header} className={c.right ? "num" : ""}>{c.cell(r)}</td>)}</tr>)}</tbody></table></div>;
}

export const Badge = ({ tone, children }: { tone: "green" | "red" | "amber" | "grey" | "blue"; children: ReactNode }) => <span className={`badge badge-${tone}`}>{children}</span>;

export function Select({ value, onChange, options, placeholder, name, required }: { value?: string | number; onChange?: (v: string) => void; options: { value: string | number; label: string }[]; placeholder?: string; name?: string; required?: boolean }) {
  // With onChange the select is controlled; without it, `value` is just the initial choice (for form fields).
  const binding = onChange
    ? { value: value === undefined ? "" : String(value), onChange: (e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) }
    : { defaultValue: value === undefined ? "" : String(value) };
  return <select className="mod-select" name={name} required={required} {...binding}>
    {placeholder !== undefined && <option value="">{placeholder}</option>}
    {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
  </select>;
}

/** Formats a generic server report (columns carry their own type) and offers a CSV download. */
export type ReportData = { title: string; columns: { key: string; label: string; type: "text" | "number" | "money" | "percent" | "date" }[]; rows: Record<string, unknown>[]; totals?: Record<string, unknown> };
export function formatCell(type: string, value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  if (type === "money") return money(Number(value));
  if (type === "percent") return `${Number(value).toFixed(1)}%`;
  if (type === "date") return dateLabel(String(value));
  return String(value);
}
export function ReportView({ report }: { report: ReportData }) {
  const [busy, setBusy] = useState(false);
  const exportCsv = () => {
    setBusy(true);
    downloadCsv(`${report.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`, report.columns.map((c) => c.label),
      report.rows.map((r) => report.columns.map((c) => (c.type === "money" ? Number(r[c.key]) / 100 : (r[c.key] as string | number | null)))));
    setBusy(false);
  };
  return <Panel title={report.title} subtitle={`${report.rows.length} row${report.rows.length === 1 ? "" : "s"}`}
    actions={<><button className="button button-secondary" disabled={busy} onClick={exportCsv}>Download CSV</button><button className="button button-secondary" onClick={() => window.print()}>Print</button></>}>
    {!report.rows.length ? <div className="table-empty">No data for these filters.</div> : <div className="table-wrap"><table>
      <thead><tr>{report.columns.map((c) => <th key={c.key} className={c.type === "text" || c.type === "date" ? "" : "num"}>{c.label.toUpperCase()}</th>)}</tr></thead>
      <tbody>{report.rows.map((r, i) => <tr key={i}>{report.columns.map((c) => <td key={c.key} className={c.type === "text" || c.type === "date" ? "" : "num"}>{formatCell(c.type, r[c.key])}</td>)}</tr>)}</tbody>
      {report.totals && <tfoot><tr>{report.columns.map((c) => <td key={c.key} className={c.type === "text" || c.type === "date" ? "" : "num"}><strong>{report.totals![c.key] === undefined ? "" : formatCell(c.type, report.totals![c.key])}</strong></td>)}</tr></tfoot>}
    </table></div>}
  </Panel>;
}
