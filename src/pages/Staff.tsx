import { useState, type FormEvent } from "react";
import { dateLabel, useApp, useLoad, type ClassRow, type Subject } from "../api";
import { Badge, DataTable, Field, Modal, Panel, Select } from "../ui";

export type StaffRow = {
  id: number; staffNo: string; fullName: string; jobTitle: string; phone: string; email: string; hiredOn: string | null; active: boolean;
  userId: number | null; loginRole: string | null; assignments: { id: number; subject: string; class: string }[];
};

export default function StaffPage() {
  const { api, can, notify, fail } = useApp();
  const canWrite = can("staff", "write");
  const [modal, setModal] = useState<"staff" | null>(null);
  const [assignFor, setAssignFor] = useState<StaffRow | null>(null);
  const [withLogin, setWithLogin] = useState(false);
  const staff = useLoad(() => api<{ staff: StaffRow[] }>("/staff"), []);
  const classes = useLoad(() => api<{ classes: ClassRow[] }>("/classes"), []);
  const subjects = useLoad(() => api<{ subjects: Subject[] }>("/subjects"), []);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) || "");
    try {
      await api("/staff", { method: "POST", body: { staffNo: text("staffNo"), fullName: text("fullName"), jobTitle: text("jobTitle") || "Teacher", phone: text("phone"), email: text("email"), tscNo: text("tscNo"), hiredOn: text("hiredOn"),
        ...(withLogin ? { login: { email: text("loginEmail"), password: text("loginPassword"), role: text("loginRole") || "teacher" } } : {}) } });
      notify("Staff member added."); setModal(null); setWithLogin(false); staff.reload();
    } catch (reason) { fail(reason); }
  }
  async function assign(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!assignFor) return;
    const f = new FormData(e.currentTarget);
    try { await api("/teaching-assignments", { method: "POST", body: { staffId: assignFor.id, subjectId: Number(f.get("subject")), classId: Number(f.get("class")) } }); notify("Assignment added."); setAssignFor(null); staff.reload(); } catch (reason) { fail(reason); }
  }
  async function unassign(id: number) {
    try { await api(`/teaching-assignments/${id}`, { method: "DELETE" }); staff.reload(); } catch (reason) { fail(reason); }
  }
  async function toggle(s: StaffRow) {
    if (!window.confirm(s.active ? `Deactivate ${s.fullName}? Their login (if any) is disabled.` : `Reactivate ${s.fullName}?`)) return;
    try { await api(`/staff/${s.id}`, { method: "PATCH", body: { active: !s.active } }); staff.reload(); } catch (reason) { fail(reason); }
  }

  return <Panel title="Teachers & staff" subtitle="Staff records, subjects taught and the classes they teach." actions={canWrite && <button className="button button-primary" onClick={() => setModal("staff")}>＋ Add staff</button>}>
    <DataTable rows={staff.data?.staff ?? []} rowKey={(s) => s.id} empty="No staff records yet." cols={[
      { header: "Staff member", cell: (s) => <div><strong>{s.fullName}</strong><small>{s.staffNo} · {s.jobTitle}</small></div> },
      { header: "Contact", cell: (s) => <div>{s.phone || "—"}<small>{s.email}</small></div> },
      { header: "Hired", cell: (s) => dateLabel(s.hiredOn) },
      { header: "Teaches", cell: (s) => s.assignments.length ? <div className="chips">{s.assignments.map((a) => <span key={a.id} className="chip">{a.subject} · {a.class}{canWrite && <button aria-label="Remove assignment" onClick={() => void unassign(a.id)}>×</button>}</span>)}</div> : "—" },
      { header: "Login", cell: (s) => s.loginRole ? <Badge tone="blue">{s.loginRole}</Badge> : "—" },
      { header: "Status", cell: (s) => <Badge tone={s.active ? "green" : "grey"}>{s.active ? "active" : "inactive"}</Badge> },
      { header: "", cell: (s) => canWrite ? <div className="row-actions"><button className="small-action" onClick={() => setAssignFor(s)}>Assign class</button><button className="small-action" onClick={() => void toggle(s)}>{s.active ? "Deactivate" : "Reactivate"}</button></div> : null },
    ]} />

    {modal === "staff" && <Modal wide title="Add a staff member" subtitle="Optionally create a login so they can sign in." onClose={() => setModal(null)}>
      <form className="form-grid" onSubmit={(e) => void create(e)}>
        <div className="field-pair"><Field label="Staff number"><input name="staffNo" required maxLength={30} /></Field><Field label="Full name"><input name="fullName" required maxLength={120} /></Field></div>
        <div className="field-pair"><Field label="Job title"><input name="jobTitle" maxLength={60} defaultValue="Teacher" /></Field><Field label="TSC number (teachers)"><input name="tscNo" maxLength={30} /></Field></div>
        <div className="field-pair"><Field label="Phone"><input name="phone" type="tel" maxLength={30} /></Field><Field label="Email"><input name="email" type="email" maxLength={254} /></Field></div>
        <Field label="Date hired"><input name="hiredOn" type="date" /></Field>
        <label className="check"><input type="checkbox" checked={withLogin} onChange={(e) => setWithLogin(e.target.checked)} /> Create a sign-in account for this person</label>
        {withLogin && <div className="login-box">
          <div className="field-pair"><Field label="Login email"><input name="loginEmail" type="email" required /></Field><Field label="Role"><Select name="loginRole" value="teacher" options={[{ value: "teacher", label: "Teacher" }, { value: "finance", label: "Finance / bursar" }, { value: "principal", label: "Principal / headteacher" }]} /></Field></div>
          <Field label="Temporary password (10+ characters)"><input name="loginPassword" type="text" required minLength={10} autoComplete="off" /></Field>
        </div>}
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Save staff member</button></div>
      </form></Modal>}

    {assignFor && <Modal title={`Assign ${assignFor.fullName}`} subtitle="Teachers can enter marks only for subjects and classes assigned to them." onClose={() => setAssignFor(null)}>
      <form className="form-grid" onSubmit={(e) => void assign(e)}>
        <div className="field-pair"><Field label="Subject"><Select name="subject" required placeholder="Select" options={(subjects.data?.subjects ?? []).map((s) => ({ value: s.id, label: s.name }))} /></Field><Field label="Class"><Select name="class" required placeholder="Select" options={(classes.data?.classes ?? []).map((c) => ({ value: c.id, label: c.name }))} /></Field></div>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setAssignFor(null)}>Cancel</button><button className="button button-primary">Assign</button></div>
      </form></Modal>}
  </Panel>;
}
