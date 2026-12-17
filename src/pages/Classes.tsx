import { useState, type FormEvent } from "react";
import { useApp, useLoad, type ClassRow, type Subject } from "../api";
import { DataTable, Field, Modal, Panel, Select, Tabs } from "../ui";
import type { StaffRow } from "./Staff";

type Slot = { id: number; classId: number; className: string; subject: string; teacher: string | null; dayOfWeek: number; startTime: string; endTime: string; room: string };
const TABS = ["Classes & streams", "Subjects", "Timetable"] as const;
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export default function ClassesPage() {
  const { api, can, notify, fail } = useApp();
  const canWrite = can("classes", "write");
  const [tab, setTab] = useState<(typeof TABS)[number]>("Classes & streams");
  const [modal, setModal] = useState<"class" | "subject" | "slot" | null>(null);
  const [ttClass, setTtClass] = useState("");
  const classes = useLoad(() => api<{ classes: ClassRow[] }>("/classes"), []);
  const subjects = useLoad(() => api<{ subjects: Subject[] }>("/subjects"), []);
  const staff = useLoad(() => api<{ staff: StaffRow[] }>("/staff"), []);
  const slots = useLoad(() => (ttClass ? api<{ slots: Slot[] }>(`/timetable?classId=${ttClass}`) : Promise.resolve(null)), [ttClass]);
  const classOptions = (classes.data?.classes ?? []).map((c) => ({ value: c.id, label: c.name }));
  const teacherOptions = (staff.data?.staff ?? []).filter((s) => s.active).map((s) => ({ value: s.id, label: s.fullName }));

  const submit = (path: string, build: (f: FormData) => unknown, done: string, reload: () => void) => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try { await api(path, { method: "POST", body: build(new FormData(e.currentTarget)) }); notify(done); setModal(null); reload(); } catch (reason) { fail(reason); }
  };
  async function setTeacher(id: number, value: string) {
    try { await api(`/classes/${id}`, { method: "PATCH", body: { classTeacherId: value ? Number(value) : null } }); notify("Class teacher updated."); classes.reload(); } catch (reason) { fail(reason); }
  }
  async function removeSlot(id: number) {
    if (!window.confirm("Remove this lesson from the timetable?")) return;
    try { await api(`/timetable/${id}`, { method: "DELETE" }); slots.reload(); } catch (reason) { fail(reason); }
  }

  const grid = new Map<string, Slot[]>();
  for (const s of slots.data?.slots ?? []) { const k = `${s.startTime}-${s.endTime}`; grid.set(k, [...(grid.get(k) ?? []), s]); }
  const periods = [...grid.keys()].sort();

  return <>
    <Tabs tabs={TABS} value={tab} onChange={setTab} />
    {tab === "Classes & streams" && <Panel title="Classes & streams" subtitle="A class is a grade plus a stream, e.g. Grade 4 East." actions={canWrite && <button className="button button-primary" onClick={() => setModal("class")}>＋ New class</button>}>
      <DataTable rows={classes.data?.classes ?? []} rowKey={(c) => c.id} empty="No classes yet. Add your first class to start registering students." cols={[
        { header: "Class", cell: (c) => <strong>{c.name}</strong> }, { header: "Grade", cell: (c) => c.grade }, { header: "Stream", cell: (c) => c.stream || "—" },
        { header: "Students", right: true, cell: (c) => c.studentCount },
        { header: "Class teacher", cell: (c) => canWrite ? <div className="select-wrap"><Select value={c.classTeacherId ?? ""} onChange={(v) => void setTeacher(c.id, v)} placeholder="Not assigned" options={teacherOptions} /></div> : c.classTeacher ?? "—" },
      ]} />
    </Panel>}

    {tab === "Subjects" && <Panel title="Subjects / learning areas" actions={canWrite && <button className="button button-primary" onClick={() => setModal("subject")}>＋ New subject</button>}>
      <DataTable rows={subjects.data?.subjects ?? []} rowKey={(s) => s.id} empty="No subjects yet." cols={[{ header: "Code", cell: (s) => <span className="admission-pill">{s.code}</span> }, { header: "Name", cell: (s) => <strong>{s.name}</strong> }]} />
    </Panel>}

    {tab === "Timetable" && <Panel title="Class timetable" subtitle="Overlapping lessons for the same class or teacher are rejected."
      actions={<><div className="select-wrap"><Select value={ttClass} onChange={setTtClass} placeholder="Choose a class" options={classOptions} /></div>{canWrite && ttClass && <button className="button button-primary" onClick={() => setModal("slot")}>＋ Add lesson</button>}</>}>
      {!ttClass ? <div className="table-empty">Choose a class to view its timetable.</div> : !periods.length ? <div className="table-empty">{slots.loading ? "Loading…" : "No lessons scheduled yet."}</div> :
        <div className="table-wrap"><table className="timetable"><thead><tr><th>TIME</th>{DAYS.slice(0, 5).map((d) => <th key={d}>{d.toUpperCase()}</th>)}</tr></thead><tbody>
          {periods.map((p) => <tr key={p}><td><strong>{p.replace("-", " – ")}</strong></td>
            {[1, 2, 3, 4, 5].map((d) => <td key={d}>{(grid.get(p) ?? []).filter((s) => s.dayOfWeek === d).map((s) => <div key={s.id} className="lesson"><strong>{s.subject}</strong><small>{[s.teacher, s.room].filter(Boolean).join(" · ")}</small>{canWrite && <button className="lesson-x" aria-label="Remove lesson" onClick={() => void removeSlot(s.id)}>×</button>}</div>)}</td>)}</tr>)}
        </tbody></table></div>}
    </Panel>}

    {modal === "class" && <Modal title="New class" onClose={() => setModal(null)}>
      <form className="form-grid" onSubmit={(e) => void submit("/classes", (f) => ({ grade: String(f.get("grade")), stream: String(f.get("stream") || ""), classTeacherId: f.get("teacher") ? Number(f.get("teacher")) : null }), "Class created.", classes.reload)(e)}>
        <div className="field-pair"><Field label="Grade / level"><input name="grade" required maxLength={40} placeholder="e.g. Grade 4" /></Field><Field label="Stream (optional)"><input name="stream" maxLength={40} placeholder="e.g. East" /></Field></div>
        <Field label="Class teacher (optional)"><Select name="teacher" placeholder="Not assigned" options={teacherOptions} /></Field>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Create class</button></div>
      </form></Modal>}
    {modal === "subject" && <Modal title="New subject" onClose={() => setModal(null)}>
      <form className="form-grid" onSubmit={(e) => void submit("/subjects", (f) => ({ code: String(f.get("code")), name: String(f.get("name")) }), "Subject added.", subjects.reload)(e)}>
        <div className="field-pair"><Field label="Code"><input name="code" required maxLength={12} placeholder="MAT" /></Field><Field label="Name"><input name="name" required maxLength={80} placeholder="Mathematics" /></Field></div>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Add subject</button></div>
      </form></Modal>}
    {modal === "slot" && <Modal title="Add a lesson" subtitle={classOptions.find((c) => String(c.value) === ttClass)?.label} onClose={() => setModal(null)}>
      <form className="form-grid" onSubmit={(e) => void submit("/timetable", (f) => ({ classId: Number(ttClass), subjectId: Number(f.get("subject")), staffId: f.get("teacher") ? Number(f.get("teacher")) : null, dayOfWeek: Number(f.get("day")), startTime: String(f.get("start")), endTime: String(f.get("end")), room: String(f.get("room") || "") }), "Lesson added.", slots.reload)(e)}>
        <div className="field-pair"><Field label="Subject"><Select name="subject" required placeholder="Select" options={(subjects.data?.subjects ?? []).map((s) => ({ value: s.id, label: s.name }))} /></Field><Field label="Teacher"><Select name="teacher" placeholder="Not assigned" options={teacherOptions} /></Field></div>
        <div className="field-pair"><Field label="Day"><Select name="day" required value="1" options={DAYS.slice(0, 5).map((d, i) => ({ value: i + 1, label: d }))} /></Field><Field label="Room"><input name="room" maxLength={40} /></Field></div>
        <div className="field-pair"><Field label="Starts"><input name="start" type="time" required defaultValue="08:00" /></Field><Field label="Ends"><input name="end" type="time" required defaultValue="08:40" /></Field></div>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Add lesson</button></div>
      </form></Modal>}
  </>;
}
