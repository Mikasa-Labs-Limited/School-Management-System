import { useState, type FormEvent } from "react";
import { capitalize, dateLabel, money, useApp, useLoad, type ClassRow } from "../api";
import { Badge, DataTable, Field, Modal, Panel, Select, Tabs } from "../ui";

export type Student = {
  id: number; admissionNo: string; firstName: string; lastName: string; grade: string; className: string; classId: number | null;
  gender: string; dateOfBirth: string | null; guardianName: string; guardianPhone: string; guardianEmail: string;
  guardianRelationship: string; address: string; status: string; enrolledOn: string;
  transportRoute: string | null; pickupPoint: string | null; dorm: string | null; bedNo: string | null;
};
type Profile = {
  student: Student; fees: { billedCents: number; paidCents: number; balanceCents: number };
  attendance: { present: number; late: number; absent: number }; parentAccounts: { id: number; name: string; email: string; active: boolean }[];
};

const TABS = ["Enrolled", "Applicants", "Withdrawn / left"] as const;
const statusTone = (s: string) => (s === "active" ? "green" : s === "applicant" ? "amber" : "grey") as "green" | "amber" | "grey";

export default function StudentsPage() {
  const { api, can, notify, fail } = useApp();
  const canWrite = can("students", "write");
  const [tab, setTab] = useState<(typeof TABS)[number]>("Enrolled");
  const [search, setSearch] = useState("");
  const [classId, setClassId] = useState("");
  const [adding, setAdding] = useState<"active" | "applicant" | null>(null);
  const [profileId, setProfileId] = useState<number | null>(null);
  const [admit, setAdmit] = useState<Student | null>(null);

  const classes = useLoad(() => api<{ classes: ClassRow[] }>("/classes"), []);
  const status = tab === "Enrolled" ? "active" : tab === "Applicants" ? "applicant" : "withdrawn";
  const students = useLoad(() => api<{ students: Student[] }>(`/students?status=${status}&search=${encodeURIComponent(search)}&classId=${classId}`), [status, search, classId]);
  const classOptions = (classes.data?.classes ?? []).map((c) => ({ value: c.id, label: c.name }));

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) || "");
    try {
      await api("/students", { method: "POST", body: {
        admissionNo: text("admissionNo"), firstName: text("firstName"), lastName: text("lastName"), gender: text("gender"),
        dateOfBirth: text("dateOfBirth"), classId: text("classId") ? Number(text("classId")) : null,
        guardianName: text("guardianName"), guardianPhone: text("guardianPhone"), guardianEmail: text("guardianEmail"),
        guardianRelationship: text("guardianRelationship"), address: text("address"), status: adding,
      } });
      notify(adding === "applicant" ? "Application recorded." : "Student registered.");
      setAdding(null); students.reload(); classes.reload();
    } catch (reason) { fail(reason); }
  }

  async function doAdmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!admit) return;
    const f = new FormData(e.currentTarget);
    try {
      await api(`/students/${admit.id}/admit`, { method: "POST", body: { classId: Number(f.get("classId")), admissionNo: String(f.get("admissionNo") || "") } });
      notify(`${admit.firstName} was admitted.`);
      setAdmit(null); students.reload(); classes.reload();
    } catch (reason) { fail(reason); }
  }

  async function setStatus(s: Student, next: "withdrawn" | "graduated" | "active") {
    if (!window.confirm(`Mark ${s.firstName} ${s.lastName} as ${next}?`)) return;
    try { await api(`/students/${s.id}`, { method: "PATCH", body: { status: next } }); notify("Student updated."); students.reload(); classes.reload(); } catch (reason) { fail(reason); }
  }

  const rows = students.data?.students ?? [];
  return <>
    <Tabs tabs={TABS} value={tab} onChange={setTab} />
    <Panel title={tab === "Enrolled" ? "Student directory" : tab === "Applicants" ? "Admissions" : "Former students"} subtitle={`${rows.length} shown`}
      actions={<>
        <label className="search-field"><span>⌕</span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search students…" aria-label="Search students" /></label>
        <div className="select-wrap"><Select value={classId} onChange={setClassId} placeholder="All classes" options={classOptions} /></div>
        {canWrite && <><button className="button button-secondary" onClick={() => setAdding("applicant")}>New application</button><button className="button button-primary" onClick={() => setAdding("active")}>＋ Register student</button></>}
      </>}>
      <DataTable rows={rows} rowKey={(s) => s.id} empty={students.loading ? "Loading…" : "No students match these filters."} cols={[
        { header: "Student", cell: (s) => <div className="student-cell"><div className="student-avatar">{s.firstName[0]}{s.lastName[0]}</div><div><strong>{s.firstName} {s.lastName}</strong><small>{s.gender ? capitalize(s.gender) : "—"}</small></div></div> },
        { header: "Admission no.", cell: (s) => <span className="admission-pill">{s.admissionNo}</span> },
        { header: "Class", cell: (s) => s.className },
        { header: "Guardian", cell: (s) => <div><strong>{s.guardianName}</strong><small>{s.guardianPhone || "No phone"}</small></div> },
        { header: "Services", cell: (s) => <span>{[s.transportRoute && `Bus: ${s.transportRoute}`, s.dorm && `Dorm: ${s.dorm}`].filter(Boolean).join(" · ") || "—"}</span> },
        { header: "Status", cell: (s) => <Badge tone={statusTone(s.status)}>{s.status}</Badge> },
        { header: "", cell: (s) => <div className="row-actions">
          <button className="small-action" onClick={() => setProfileId(s.id)}>Profile</button>
          {canWrite && s.status === "applicant" && <button className="small-action" onClick={() => setAdmit(s)}>Admit</button>}
          {canWrite && s.status === "active" && <button className="small-action" onClick={() => void setStatus(s, "withdrawn")}>Withdraw</button>}
          {canWrite && s.status === "withdrawn" && <button className="small-action" onClick={() => void setStatus(s, "active")}>Re-admit</button>}
        </div> },
      ]} />
    </Panel>

    {adding && <Modal wide title={adding === "applicant" ? "New admission application" : "Register a student"} subtitle="Student details and parent / guardian contacts." onClose={() => setAdding(null)}>
      <form className="form-grid" onSubmit={(e) => void create(e)}>
        {adding === "active" && <Field label="Admission number"><input name="admissionNo" required maxLength={30} placeholder="e.g. 2026/014" /></Field>}
        <div className="field-pair"><Field label="First name"><input name="firstName" required maxLength={80} /></Field><Field label="Last name"><input name="lastName" required maxLength={80} /></Field></div>
        <div className="field-pair"><Field label="Gender"><Select name="gender" placeholder="Select" options={[{ value: "male", label: "Male" }, { value: "female", label: "Female" }]} /></Field><Field label="Date of birth"><input name="dateOfBirth" type="date" /></Field></div>
        <Field label={adding === "active" ? "Class" : "Class applying for (optional)"}><Select name="classId" placeholder="Select class" options={classOptions} /></Field>
        <div className="field-pair"><Field label="Parent / guardian name"><input name="guardianName" required maxLength={120} /></Field><Field label="Relationship"><input name="guardianRelationship" maxLength={40} placeholder="e.g. Mother" /></Field></div>
        <div className="field-pair"><Field label="Phone (SMS)"><input name="guardianPhone" type="tel" maxLength={30} placeholder="07XX XXX XXX" /></Field><Field label="Email"><input name="guardianEmail" type="email" maxLength={254} /></Field></div>
        <Field label="Home address"><input name="address" maxLength={200} /></Field>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setAdding(null)}>Cancel</button><button className="button button-primary">Save</button></div>
      </form>
    </Modal>}

    {admit && <Modal title={`Admit ${admit.firstName} ${admit.lastName}`} subtitle="Assign a class. Leave the admission number blank to generate one." onClose={() => setAdmit(null)}>
      <form className="form-grid" onSubmit={(e) => void doAdmit(e)}>
        <Field label="Class"><Select name="classId" required value={admit.classId ?? ""} placeholder="Select class" options={classOptions} /></Field>
        <Field label="Admission number (optional)"><input name="admissionNo" maxLength={30} /></Field>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setAdmit(null)}>Cancel</button><button className="button button-primary">Admit student</button></div>
      </form>
    </Modal>}

    {profileId !== null && <ProfileModal id={profileId} onClose={() => setProfileId(null)} />}
  </>;
}

function ProfileModal({ id, onClose }: { id: number; onClose: () => void }) {
  const { api } = useApp();
  const p = useLoad(() => api<Profile>(`/students/${id}`), [id]);
  const s = p.data?.student;
  return <Modal wide title={s ? `${s.firstName} ${s.lastName}` : "Student profile"} subtitle={s ? `${s.admissionNo} · ${s.className}` : "Loading…"} onClose={onClose}>
    {!p.data || !s ? <div className="table-empty">Loading…</div> : <div className="profile-grid">
      <section><h3>Personal</h3><dl>
        <dt>Gender</dt><dd>{s.gender ? capitalize(s.gender) : "—"}</dd><dt>Date of birth</dt><dd>{dateLabel(s.dateOfBirth)}</dd>
        <dt>Enrolled</dt><dd>{dateLabel(s.enrolledOn)}</dd><dt>Address</dt><dd>{s.address || "—"}</dd></dl></section>
      <section><h3>Parent / guardian</h3><dl>
        <dt>Name</dt><dd>{s.guardianName}{s.guardianRelationship ? ` (${s.guardianRelationship})` : ""}</dd><dt>Phone</dt><dd>{s.guardianPhone || "—"}</dd>
        <dt>Email</dt><dd>{s.guardianEmail || "—"}</dd><dt>Portal login</dt>
        <dd>{p.data.parentAccounts.length ? p.data.parentAccounts.map((a) => a.email).join(", ") : "None yet — create one under Users & roles"}</dd></dl></section>
      <section><h3>Fees</h3><dl><dt>Billed</dt><dd>{money(p.data.fees.billedCents)}</dd><dt>Paid</dt><dd>{money(p.data.fees.paidCents)}</dd><dt>Balance</dt><dd><strong>{money(p.data.fees.balanceCents)}</strong></dd></dl></section>
      <section><h3>Attendance (all time)</h3><dl><dt>Present</dt><dd>{p.data.attendance.present}</dd><dt>Late</dt><dd>{p.data.attendance.late}</dd><dt>Absent</dt><dd>{p.data.attendance.absent}</dd></dl></section>
      <section><h3>Services</h3><dl><dt>Transport</dt><dd>{s.transportRoute ? `${s.transportRoute}${s.pickupPoint ? ` · ${s.pickupPoint}` : ""}` : "Not on transport"}</dd>
        <dt>Boarding</dt><dd>{s.dorm ? `${s.dorm}${s.bedNo ? ` · bed ${s.bedNo}` : ""}` : "Day scholar"}</dd></dl></section>
    </div>}
  </Modal>;
}
