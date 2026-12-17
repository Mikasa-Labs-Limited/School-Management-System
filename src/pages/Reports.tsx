import { useState } from "react";
import { addDays, todayISO, useApp, useLoad, type ClassRow } from "../api";
import { Panel, ReportView, Select, Tabs, type ReportData } from "../ui";

type Exam = { id: number; name: string; term: string; year: number };
const REPORTS: Record<string, { label: string; module: string; family: string; type: string; needs: ("class" | "dates" | "exam")[] }[]> = {
  Students: [
    { label: "Enrolment by class", module: "students", family: "students", type: "", needs: [] },
    { label: "Student register", module: "students", family: "students", type: "register", needs: ["class"] },
  ],
  Fees: [
    { label: "Summary by class", module: "fees", family: "fees", type: "", needs: [] },
    { label: "Arrears", module: "fees", family: "fees", type: "arrears", needs: ["class"] },
    { label: "Payments received", module: "fees", family: "fees", type: "payments", needs: ["class", "dates"] },
  ],
  Attendance: [
    { label: "By student", module: "attendance", family: "attendance", type: "", needs: ["class", "dates"] },
    { label: "Daily totals", module: "attendance", family: "attendance", type: "daily", needs: ["class", "dates"] },
  ],
  "Exams & CBC": [
    { label: "Class performance", module: "exams", family: "exams", type: "", needs: ["exam"] },
    { label: "Subject performance", module: "exams", family: "exams", type: "subjects", needs: ["exam", "class"] },
    { label: "CBC level distribution", module: "exams", family: "exams", type: "distribution", needs: ["exam", "class"] },
    { label: "Student ranking", module: "exams", family: "exams", type: "ranking", needs: ["exam", "class"] },
  ],
};

export default function ReportsPage() {
  const { api, can, fail } = useApp();
  const groups = Object.keys(REPORTS).filter((g) => REPORTS[g].some((r) => can(r.module, "read")));
  const [group, setGroup] = useState(groups[0] ?? "Students");
  const available = (REPORTS[group] ?? []).filter((r) => can(r.module, "read"));
  const [index, setIndex] = useState(0);
  const [classId, setClassId] = useState("");
  const [examId, setExamId] = useState("");
  const [from, setFrom] = useState(addDays(todayISO(), -30));
  const [to, setTo] = useState(todayISO());
  const [report, setReport] = useState<ReportData | null>(null);
  const [busy, setBusy] = useState(false);
  const classes = useLoad(() => api<{ classes: ClassRow[] }>("/classes"), []);
  const exams = useLoad(() => (can("exams", "read") ? api<{ exams: Exam[] }>("/exams") : Promise.resolve(null)), []);

  const def = available[Math.min(index, available.length - 1)];
  async function run() {
    if (!def) return;
    if (def.needs.includes("exam") && !examId) { fail(new Error("Choose an exam for this report.")); return; }
    setBusy(true);
    try {
      const q = new URLSearchParams({ type: def.type });
      if (def.needs.includes("class") && classId) q.set("classId", classId);
      if (def.needs.includes("dates")) { q.set("from", from); q.set("to", to); }
      if (def.needs.includes("exam")) q.set("examId", examId);
      const r = await api<{ report: ReportData }>(`/reports/${def.family}?${q}`);
      setReport(r.report);
    } catch (reason) { fail(reason); } finally { setBusy(false); }
  }

  return <>
    <Tabs tabs={groups as readonly string[]} value={group} onChange={(g) => { setGroup(g); setIndex(0); setReport(null); }} />
    <Panel title="Report builder" subtitle="Pick a report and filters, then run it. Download as CSV for Excel or print."
      actions={<button className="button button-primary" disabled={busy} onClick={() => void run()}>{busy ? "Running…" : "Run report"}</button>}>
      <div className="filters">
        <label className="date-field"><span>REPORT</span><Select value={index} onChange={(v) => { setIndex(Number(v)); setReport(null); }} options={available.map((r, i) => ({ value: i, label: r.label }))} /></label>
        {def?.needs.includes("exam") && <label className="date-field"><span>EXAM</span><Select value={examId} onChange={setExamId} placeholder="Choose exam" options={(exams.data?.exams ?? []).map((e) => ({ value: e.id, label: `${e.name} · ${e.term} ${e.year}` }))} /></label>}
        {def?.needs.includes("class") && <label className="date-field"><span>CLASS</span><Select value={classId} onChange={setClassId} placeholder="All classes" options={(classes.data?.classes ?? []).map((c) => ({ value: c.id, label: c.name }))} /></label>}
        {def?.needs.includes("dates") && <><label className="date-field"><span>FROM</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label><label className="date-field"><span>TO</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label></>}
      </div>
    </Panel>
    {report && <ReportView report={report} />}
  </>;
}
