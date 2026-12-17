import { useEffect, useState } from "react";
import { capitalize, dateLabel, dateTimeLabel, money, printHtml, reportCardHtml, useApp, useLoad, type ReportCard } from "../api";
import { Badge, DataTable, Panel, Select, StatCard, Tabs } from "../ui";

type Child = { id: number; admissionNo: string; firstName: string; lastName: string; grade: string; className: string; status: string; balanceCents: number };
type Invoice = { id: number; description: string; amountCents: number; dueDate: string; category: string; paidCents: number };
type Payment = { id: number; receiptNo: string; amountCents: number; paidOn: string; method: string; description: string };
type Att = { summary: { present: number; late: number; absent: number; total: number }; recent: { date: string; status: string }[] };
type ExamRow = { id: number; name: string; term: string; year: number; subjects: number };
type Note = { id: number; title: string; body: string; createdAt: string; readAt?: string | null; className?: string | null };
const TABS = ["Overview", "Fees", "Attendance", "Results", "Notices"] as const;

export default function PortalPage() {
  const { api, user } = useApp();
  const [tab, setTab] = useState<(typeof TABS)[number]>("Overview");
  const [childId, setChildId] = useState("");
  const children = useLoad(() => api<{ children: Child[] }>("/portal/children"), []);
  const notices = useLoad(() => api<{ notifications: Note[]; unread: number }>("/portal/notifications"), []);
  useEffect(() => { if (!childId && children.data?.children.length) setChildId(String(children.data.children[0].id)); }, [children.data, childId]);
  const list = children.data?.children ?? [];
  const child = list.find((c) => String(c.id) === childId);

  if (!children.loading && !list.length) return <Panel title={`Welcome, ${user.name.split(" ")[0]}`}><div className="table-empty">No students are linked to your account yet. Please ask the school office to link your child's admission number.</div></Panel>;

  return <>
    <Tabs tabs={TABS} value={tab} onChange={setTab} />
    {tab !== "Notices" && list.length > 1 && <Panel title="Select child" actions={<div className="select-wrap wide"><Select value={childId} onChange={setChildId} options={list.map((c) => ({ value: c.id, label: `${c.firstName} ${c.lastName} — ${c.className}` }))} /></div>}><span /></Panel>}
    {tab === "Overview" && <div className="stats-grid">{list.map((c) => <StatCard key={c.id} label={`${c.firstName} ${c.lastName}`} value={money(c.balanceCents)} detail={`${c.className} · fee balance`} icon="◉" tone={c.balanceCents > 0 ? "amber" : "green"} />)}
      <StatCard label="Unread notifications" value={String(notices.data?.unread ?? 0)} detail="Open the Notices tab" icon="!" tone="purple" /></div>}
    {tab === "Fees" && child && <Fees id={child.id} />}
    {tab === "Attendance" && child && <Attendance id={child.id} />}
    {tab === "Results" && child && <Results id={child.id} />}
    {tab === "Notices" && <Notices onRead={notices.reload} />}
  </>;
}

function Fees({ id }: { id: number }) {
  const { api } = useApp();
  const d = useLoad(() => api<{ invoices: Invoice[]; payments: Payment[] }>(`/portal/children/${id}/fees`), [id]);
  return <>
    <Panel title="Fee statement" subtitle="Invoices and what has been paid.">
      <DataTable rows={d.data?.invoices ?? []} rowKey={(i) => i.id} empty="No invoices yet." cols={[
        { header: "Description", cell: (i) => <div>{i.description}<small>{capitalize(i.category)}</small></div> }, { header: "Due", cell: (i) => dateLabel(i.dueDate) },
        { header: "Amount", right: true, cell: (i) => money(i.amountCents) }, { header: "Paid", right: true, cell: (i) => money(i.paidCents) },
        { header: "Balance", right: true, cell: (i) => <strong>{money(Math.max(i.amountCents - i.paidCents, 0))}</strong> },
        { header: "Status", cell: (i) => i.amountCents - i.paidCents <= 0 ? <Badge tone="green">Paid</Badge> : i.paidCents > 0 ? <Badge tone="amber">Partial</Badge> : <Badge tone="red">Unpaid</Badge> }]} />
    </Panel>
    <Panel title="Payments received"><DataTable rows={d.data?.payments ?? []} rowKey={(p) => p.id} empty="No payments yet." cols={[
      { header: "Receipt", cell: (p) => <span className="admission-pill">{p.receiptNo}</span> }, { header: "Date", cell: (p) => dateLabel(p.paidOn) },
      { header: "For", cell: (p) => p.description }, { header: "Method", cell: (p) => capitalize(p.method) }, { header: "Amount", right: true, cell: (p) => <strong>{money(p.amountCents)}</strong> }]} /></Panel>
  </>;
}

function Attendance({ id }: { id: number }) {
  const { api } = useApp();
  const d = useLoad(() => api<Att>(`/portal/children/${id}/attendance`), [id]);
  const s = d.data?.summary;
  const rate = s && s.total ? Math.round(((s.present + s.late) / s.total) * 100) : 0;
  return <>
    <div className="stats-grid"><StatCard label="Attendance rate" value={`${rate}%`} detail={`${s?.total ?? 0} days recorded`} icon="◷" tone="blue" /><StatCard label="Present" value={String(s?.present ?? 0)} icon="✓" tone="green" /><StatCard label="Late" value={String(s?.late ?? 0)} icon="◷" tone="amber" /><StatCard label="Absent" value={String(s?.absent ?? 0)} icon="!" tone="purple" /></div>
    <Panel title="Last 30 school days"><DataTable rows={d.data?.recent ?? []} rowKey={(r) => r.date} empty="No attendance recorded yet." cols={[{ header: "Date", cell: (r) => dateLabel(r.date) }, { header: "Status", cell: (r) => <Badge tone={r.status === "present" ? "green" : r.status === "late" ? "amber" : "red"}>{r.status}</Badge> }]} /></Panel>
  </>;
}

function Results({ id }: { id: number }) {
  const { api, fail } = useApp();
  const d = useLoad(() => api<{ exams: ExamRow[] }>(`/portal/children/${id}/results`), [id]);
  const [card, setCard] = useState<ReportCard | null>(null);
  async function open(examId: number) {
    try { const r = await api<{ card: ReportCard }>(`/portal/children/${id}/report-card/${examId}`); setCard(r.card); } catch (reason) { fail(reason); }
  }
  useEffect(() => setCard(null), [id]);
  return <>
    <Panel title="Exam results" subtitle="Open an exam to see subject levels and class position.">
      <DataTable rows={d.data?.exams ?? []} rowKey={(e) => e.id} empty="No results published yet." cols={[{ header: "Exam", cell: (e) => <strong>{e.name}</strong> }, { header: "Term", cell: (e) => `${e.term} ${e.year}` }, { header: "Subjects", right: true, cell: (e) => e.subjects }, { header: "", cell: (e) => <button className="small-action" onClick={() => void open(e.id)}>View report card</button> }]} />
    </Panel>
    {card && <Panel title={`${card.exam.name} · ${card.exam.term} ${card.exam.year}`} subtitle={`Mean ${card.meanPercent}% · ${card.overallLevel ?? ""} ${card.overallLabel ?? ""} · Position ${card.position ?? "—"} of ${card.classSize}`} actions={<button className="button button-secondary" onClick={() => printHtml("Report card", reportCardHtml(card))}>Print</button>}>
      <DataTable rows={card.subjects} rowKey={(s) => s.subject} cols={[{ header: "Learning area", cell: (s) => s.subject }, { header: "Score", right: true, cell: (s) => `${s.score}/${s.outOf}` }, { header: "%", right: true, cell: (s) => s.percent }, { header: "Level", cell: (s) => <Badge tone={s.level.startsWith("EE") ? "green" : s.level.startsWith("ME") ? "blue" : s.level.startsWith("AE") ? "amber" : "red"}>{s.level}</Badge> }, { header: "Performance", cell: (s) => s.label }]} />
      {(card.remarks.teacherRemark || card.remarks.principalRemark) && <p className="register-footnote"><strong>Teacher:</strong> {card.remarks.teacherRemark || "—"} &nbsp; <strong>Head teacher:</strong> {card.remarks.principalRemark || "—"}</p>}
    </Panel>}
  </>;
}

function Notices({ onRead }: { onRead: () => void }) {
  const { api } = useApp();
  const n = useLoad(() => api<{ notifications: Note[]; unread: number }>("/portal/notifications"), []);
  const a = useLoad(() => api<{ announcements: Note[] }>("/portal/announcements"), []);
  async function readAll() { await api("/portal/notifications/read-all", { method: "POST", body: {} }); n.reload(); onRead(); }
  return <>
    <Panel title="Notifications" subtitle={`${n.data?.unread ?? 0} unread`} actions={<button className="button button-secondary" onClick={() => void readAll()}>Mark all read</button>}>
      <DataTable rows={n.data?.notifications ?? []} rowKey={(x) => x.id} empty="No notifications." cols={[{ header: "", cell: (x) => (x.readAt ? null : <Badge tone="blue">new</Badge>) }, { header: "Message", cell: (x) => <div><strong>{x.title}</strong><small className="wrap">{x.body}</small></div> }, { header: "When", cell: (x) => dateTimeLabel(x.createdAt) }]} />
    </Panel>
    <Panel title="School announcements"><DataTable rows={a.data?.announcements ?? []} rowKey={(x) => x.id} empty="No announcements." cols={[{ header: "Announcement", cell: (x) => <div><strong>{x.title}</strong><small className="wrap">{x.body}</small></div> }, { header: "For", cell: (x) => x.className ?? "Everyone" }, { header: "Posted", cell: (x) => dateTimeLabel(x.createdAt) }]} /></Panel>
  </>;
}
