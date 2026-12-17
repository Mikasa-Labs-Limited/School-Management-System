import { useEffect, useState, type FormEvent } from "react";
import { printHtml, reportCardHtml, useApp, useLoad, type ClassRow, type ReportCard, type Subject } from "../api";
import { Badge, DataTable, Field, Modal, Panel, Select, Tabs } from "../ui";
import type { Student } from "./Students";

type Exam = { id: number; name: string; term: string; year: number; markCount: number };
type MarkRow = { studentId: number; admissionNo: string; firstName: string; lastName: string; score: number | null; outOf: number | null };
type Band = { level: string; label: string; minPct: number; maxPct: number; points: number };
const TABS = ["Marks entry", "Report cards", "CBC grading scale"] as const;

const levelTone = (level: string) => (level.startsWith("EE") ? "green" : level.startsWith("ME") ? "blue" : level.startsWith("AE") ? "amber" : "red") as "green" | "blue" | "amber" | "red";

export default function ExamsPage() {
  const { api, can, notify, fail, user } = useApp();
  const [tab, setTab] = useState<(typeof TABS)[number]>("Marks entry");
  const [creating, setCreating] = useState(false);
  const exams = useLoad(() => api<{ exams: Exam[] }>("/exams"), []);
  const classes = useLoad(() => api<{ classes: ClassRow[] }>("/classes"), []);
  const subjects = useLoad(() => api<{ subjects: Subject[] }>("/subjects"), []);
  const scale = useLoad(() => api<{ scale: Band[] }>("/grading-scale"), []);
  const [examId, setExamId] = useState("");
  const [classId, setClassId] = useState("");
  const [subjectId, setSubjectId] = useState("");
  const examOptions = (exams.data?.exams ?? []).map((e) => ({ value: e.id, label: `${e.name} · ${e.term} ${e.year}` }));
  const classOptions = (classes.data?.classes ?? []).map((c) => ({ value: c.id, label: c.name }));

  useEffect(() => { if (!examId && exams.data?.exams.length) setExamId(String(exams.data.exams[0].id)); }, [exams.data, examId]);

  async function createExam(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try { await api("/exams", { method: "POST", body: { name: String(f.get("name")), term: String(f.get("term")), year: Number(f.get("year")), startDate: String(f.get("startDate") || "") } }); notify("Exam created."); setCreating(false); exams.reload(); } catch (reason) { fail(reason); }
  }

  const canCreate = can("exams", "write") && user.role !== "teacher";
  return <>
    <Tabs tabs={TABS} value={tab} onChange={setTab} />
    <Panel title="Select exam" subtitle="Marks, report cards and reports are all tied to an exam."
      actions={<><div className="select-wrap wide"><Select value={examId} onChange={setExamId} placeholder="Choose an exam" options={examOptions} /></div>{canCreate && <button className="button button-primary" onClick={() => setCreating(true)}>＋ New exam</button>}</>}><span /></Panel>

    {tab === "Marks entry" && <MarksEntry examId={examId} classId={classId} setClassId={setClassId} subjectId={subjectId} setSubjectId={setSubjectId}
      classOptions={classOptions} subjects={subjects.data?.subjects ?? []} onSaved={exams.reload} />}
    {tab === "Report cards" && <ReportCards examId={examId} classOptions={classOptions} />}
    {tab === "CBC grading scale" && <Panel title="CBC performance levels" subtitle="Scores are converted to a percentage, then mapped to these levels.">
      <DataTable rows={scale.data?.scale ?? []} rowKey={(b) => b.level} cols={[
        { header: "Level", cell: (b) => <Badge tone={levelTone(b.level)}>{b.level}</Badge> }, { header: "Performance", cell: (b) => b.label },
        { header: "Marks %", cell: (b) => `${b.minPct} – ${b.maxPct}` }, { header: "Points", right: true, cell: (b) => b.points }]} />
      <p className="register-footnote">Bands are stored in the <strong>grading_scale</strong> table. Confirm them against your school's assessment policy before issuing report cards.</p>
    </Panel>}

    {creating && <Modal title="New exam" subtitle="e.g. Opener, Mid-term, End of term." onClose={() => setCreating(false)}>
      <form className="form-grid" onSubmit={(e) => void createExam(e)}>
        <Field label="Exam name"><input name="name" required maxLength={80} /></Field>
        <div className="field-pair"><Field label="Term"><Select name="term" value="Term 1" options={["Term 1", "Term 2", "Term 3"].map((t) => ({ value: t, label: t }))} /></Field><Field label="Year"><input name="year" type="number" required defaultValue={new Date().getFullYear()} /></Field></div>
        <Field label="Start date (optional)"><input name="startDate" type="date" /></Field>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setCreating(false)}>Cancel</button><button className="button button-primary">Create exam</button></div>
      </form></Modal>}
  </>;
}

function MarksEntry(p: { examId: string; classId: string; setClassId: (v: string) => void; subjectId: string; setSubjectId: (v: string) => void; classOptions: { value: number; label: string }[]; subjects: Subject[]; onSaved: () => void }) {
  const { api, can, notify, fail } = useApp();
  const ready = Boolean(p.examId && p.classId && p.subjectId);
  const marks = useLoad(() => (ready ? api<{ marks: MarkRow[]; canEdit: boolean }>(`/marks?examId=${p.examId}&classId=${p.classId}&subjectId=${p.subjectId}`) : Promise.resolve(null)), [p.examId, p.classId, p.subjectId]);
  const [scores, setScores] = useState<Record<number, string>>({});
  const [outOf, setOutOf] = useState("100");
  useEffect(() => {
    const m = marks.data?.marks ?? [];
    setScores(Object.fromEntries(m.map((r) => [r.studentId, r.score === null ? "" : String(r.score)])));
    const existing = m.find((r) => r.outOf);
    if (existing?.outOf) setOutOf(String(existing.outOf));
  }, [marks.data]);

  async function save() {
    const max = Number(outOf);
    const records = Object.entries(scores).map(([id, v]) => ({ studentId: Number(id), score: v.trim() === "" ? null : Number(v) }));
    if (records.some((r) => r.score !== null && (Number.isNaN(r.score) || r.score < 0 || r.score > max))) { fail(new Error(`Scores must be between 0 and ${max}.`)); return; }
    try { await api("/marks", { method: "PUT", body: { examId: Number(p.examId), classId: Number(p.classId), subjectId: Number(p.subjectId), outOf: max, records } }); notify("Marks saved."); marks.reload(); p.onSaved(); } catch (reason) { fail(reason); }
  }
  const editable = can("exams", "write") && marks.data?.canEdit !== false;
  const rows = marks.data?.marks ?? [];
  return <Panel title="Marks entry" subtitle={editable ? "Enter a score per learner, then save. Leave blank to clear." : "You can only enter marks for classes and subjects assigned to you."}
    actions={<>
      <div className="select-wrap"><Select value={p.classId} onChange={p.setClassId} placeholder="Class" options={p.classOptions} /></div>
      <div className="select-wrap"><Select value={p.subjectId} onChange={p.setSubjectId} placeholder="Subject" options={p.subjects.map((s) => ({ value: s.id, label: s.name }))} /></div>
      <label className="date-field"><span>OUT OF</span><input type="number" min="1" max="1000" value={outOf} onChange={(e) => setOutOf(e.target.value)} disabled={!editable} /></label>
      {editable && ready && <button className="button button-primary" onClick={() => void save()}>Save marks</button>}
    </>}>
    {!ready ? <div className="table-empty">Choose an exam, class and subject to enter marks.</div> :
      <DataTable rows={rows} rowKey={(r) => r.studentId} empty={marks.loading ? "Loading…" : "No students in this class."} cols={[
        { header: "Student", cell: (r) => <strong>{r.firstName} {r.lastName}</strong> }, { header: "Admission no.", cell: (r) => <span className="admission-pill">{r.admissionNo}</span> },
        { header: `Score (/${outOf})`, cell: (r) => <input className="score-input" type="number" min="0" max={outOf} step="0.5" disabled={!editable} value={scores[r.studentId] ?? ""} onChange={(e) => setScores((cur) => ({ ...cur, [r.studentId]: e.target.value }))} /> },
        { header: "%", right: true, cell: (r) => { const v = Number(scores[r.studentId]); return scores[r.studentId] === "" || Number.isNaN(v) ? "—" : `${((v / Number(outOf)) * 100).toFixed(0)}%`; } },
      ]} />}
  </Panel>;
}

function ReportCards({ examId, classOptions }: { examId: string; classOptions: { value: number; label: string }[] }) {
  const { api, notify, fail } = useApp();
  const [classId, setClassId] = useState("");
  const [studentId, setStudentId] = useState("");
  const [remark, setRemark] = useState<{ card: ReportCard } | null>(null);
  const students = useLoad(() => (classId ? api<{ students: Student[] }>(`/students?status=active&classId=${classId}`) : Promise.resolve(null)), [classId]);

  async function load(): Promise<ReportCard[]> {
    const q = studentId ? `studentId=${studentId}` : `classId=${classId}`;
    const r = await api<{ cards: ReportCard[] }>(`/report-cards?examId=${examId}&${q}`);
    return r.cards;
  }
  async function print() {
    if (!examId || !classId) { fail(new Error("Choose an exam and a class.")); return; }
    try { const cards = await load(); if (!cards.length) { fail(new Error("No marks have been entered for this selection yet.")); return; } printHtml("Report cards", cards.map(reportCardHtml).join("")); } catch (reason) { fail(reason); }
  }
  async function openRemarks() {
    if (!examId || !studentId) { fail(new Error("Choose a single student to write remarks.")); return; }
    try { const cards = await load(); if (!cards[0]) { fail(new Error("No marks yet for this student.")); return; } setRemark({ card: cards[0] }); } catch (reason) { fail(reason); }
  }
  async function saveRemarks(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      const body: Record<string, unknown> = { examId: Number(examId), studentId: Number(studentId), teacherRemark: String(f.get("teacher") || "") };
      if (f.has("principal")) body.principalRemark = String(f.get("principal") || "");
      await api("/report-remarks", { method: "PUT", body }); notify("Remarks saved."); setRemark(null);
    } catch (reason) { fail(reason); }
  }
  const { user } = useApp();
  return <Panel title="Report cards" subtitle="Print one learner or the whole class. Class position is calculated from the mean %."
    actions={<>
      <div className="select-wrap"><Select value={classId} onChange={(v) => { setClassId(v); setStudentId(""); }} placeholder="Class" options={classOptions} /></div>
      <div className="select-wrap"><Select value={studentId} onChange={setStudentId} placeholder="Whole class" options={(students.data?.students ?? []).map((s) => ({ value: s.id, label: `${s.firstName} ${s.lastName}` }))} /></div>
      <button className="button button-secondary" onClick={() => void openRemarks()}>Write remarks</button>
      <button className="button button-primary" onClick={() => void print()}>Print report cards</button>
    </>}>
    <div className="table-empty">Choose a class (and optionally one learner), then print. Cards open in a print-ready window — use “Save as PDF” to share digitally.</div>
    {remark && <Modal title={`Remarks — ${remark.card.student.firstName} ${remark.card.student.lastName}`} subtitle={`${remark.card.exam.name} · mean ${remark.card.meanPercent}% · position ${remark.card.position ?? "—"}`} onClose={() => setRemark(null)}>
      <form className="form-grid" onSubmit={(e) => void saveRemarks(e)}>
        <Field label="Class teacher's remark"><textarea name="teacher" rows={3} maxLength={300} defaultValue={remark.card.remarks.teacherRemark} /></Field>
        {user.role !== "teacher" && <Field label="Head teacher's remark"><textarea name="principal" rows={3} maxLength={300} defaultValue={remark.card.remarks.principalRemark} /></Field>}
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setRemark(null)}>Cancel</button><button className="button button-primary">Save remarks</button></div>
      </form></Modal>}
  </Panel>;
}
