import { useState, type FormEvent } from "react";
import { capitalize, dateTimeLabel, useApp, useLoad, type Role } from "../api";
import { Badge, DataTable, Field, Modal, Panel, Select, Tabs } from "../ui";

type UserRow = { id: number; email: string; fullName: string; role: Role; active: boolean; children: { id: number; name: string; admissionNo: string }[] };
type AuditRow = { id: number; userName: string; action: string; entity: string; entityId: number | null; detail: string; ip: string; createdAt: string };
const TABS = ["Accounts", "Permissions", "Audit log"] as const;
const ROLES: Role[] = ["admin", "principal", "teacher", "finance", "parent"];
const MODULE_LABELS: Record<string, string> = { dashboard: "Admin dashboard", students: "Students", fees: "Fees", attendance: "Attendance", exams: "Exams & CBC", staff: "Teachers & staff", classes: "Classes & timetable", transport: "Transport", boarding: "Boarding", library: "Library", communication: "Communication", reports: "Reports", users: "Users & roles", portal: "Parent portal" };

function randomPassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint32Array(12));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

export default function UsersPage() {
  const { api, notify, fail, perms, user } = useApp();
  const [tab, setTab] = useState<(typeof TABS)[number]>("Accounts");
  const [editing, setEditing] = useState<UserRow | "new" | null>(null);
  const [role, setRole] = useState<Role>("parent");
  const [password, setPassword] = useState("");
  const users = useLoad(() => api<{ users: UserRow[] }>("/users"), []);
  const audit = useLoad(() => (tab === "Audit log" ? api<{ entries: AuditRow[] }>("/audit-log") : Promise.resolve(null)), [tab]);

  function open(u: UserRow | "new") { setEditing(u); setRole(u === "new" ? "parent" : u.role); setPassword(u === "new" ? randomPassword() : ""); }

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const admissionNos = String(f.get("admissionNos") || "").split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    try {
      let missing: string[] = [];
      if (editing === "new") {
        const r = await api<{ unknownAdmissionNos: string[] }>("/users", { method: "POST", body: { email: String(f.get("email")), fullName: String(f.get("fullName")), role, password, admissionNos } });
        missing = r.unknownAdmissionNos;
        notify(`Account created. Share the password securely: ${password}`);
      } else if (editing) {
        const body: Record<string, unknown> = { fullName: String(f.get("fullName")), role };
        if (password) body.password = password;
        if (role === "parent") body.admissionNos = admissionNos;
        const r = await api<{ unknownAdmissionNos: string[] }>(`/users/${editing.id}`, { method: "PATCH", body });
        missing = r.unknownAdmissionNos; notify("Account updated.");
      }
      if (missing.length) fail(new Error(`Saved, but these admission numbers were not found: ${missing.join(", ")}`));
      setEditing(null); users.reload();
    } catch (reason) { fail(reason); }
  }
  async function toggle(u: UserRow) {
    if (!window.confirm(u.active ? `Deactivate ${u.fullName}? They are signed out immediately.` : `Reactivate ${u.fullName}?`)) return;
    try { await api(`/users/${u.id}`, { method: "PATCH", body: { active: !u.active } }); users.reload(); } catch (reason) { fail(reason); }
  }

  const editingUser = editing && editing !== "new" ? editing : null;
  return <>
    <Tabs tabs={TABS} value={tab} onChange={setTab} />
    {tab === "Accounts" && <Panel title="User accounts" subtitle="Staff and parent sign-ins." actions={<button className="button button-primary" onClick={() => open("new")}>＋ New account</button>}>
      <DataTable rows={users.data?.users ?? []} rowKey={(u) => u.id} cols={[
        { header: "Name", cell: (u) => <div><strong>{u.fullName}</strong><small>{u.email}</small></div> }, { header: "Role", cell: (u) => <Badge tone={u.role === "parent" ? "amber" : "blue"}>{u.role}</Badge> },
        { header: "Linked children", cell: (u) => u.role === "parent" ? (u.children.length ? u.children.map((c) => c.name).join(", ") : <span className="muted-text">None</span>) : "—" },
        { header: "Status", cell: (u) => <Badge tone={u.active ? "green" : "grey"}>{u.active ? "active" : "disabled"}</Badge> },
        { header: "", cell: (u) => <div className="row-actions"><button className="small-action" onClick={() => open(u)}>Edit</button>{u.id !== user.id && <button className="small-action" onClick={() => void toggle(u)}>{u.active ? "Deactivate" : "Reactivate"}</button>}</div> }]} />
    </Panel>}

    {tab === "Permissions" && <Panel title="Role permissions" subtitle="What each role can open (R) and change (W). Enforced by the server on every request.">
      <div className="table-wrap"><table className="perm-table"><thead><tr><th>MODULE</th>{ROLES.map((r) => <th key={r} className="num">{r.toUpperCase()}</th>)}</tr></thead><tbody>
        {Object.entries(perms).map(([m, p]) => <tr key={m}><td><strong>{MODULE_LABELS[m] ?? capitalize(m)}</strong></td>{ROLES.map((r) => <td key={r} className="num">{p.write.includes(r) ? <Badge tone="green">R W</Badge> : p.read.includes(r) ? <Badge tone="blue">R</Badge> : <span className="muted-text">—</span>}</td>)}</tr>)}
      </tbody></table></div>
      <p className="register-footnote">Teachers can enter marks only for subjects and classes assigned to them (Teachers & staff → Assign class). Parents see only their own linked children.</p>
    </Panel>}

    {tab === "Audit log" && <Panel title="Audit log" subtitle="Append-only record of sensitive changes (payments, marks, students, accounts). Latest 200.">
      <DataTable rows={audit.data?.entries ?? []} rowKey={(a) => a.id} empty={audit.loading ? "Loading…" : "No activity recorded yet."} cols={[
        { header: "When", cell: (a) => dateTimeLabel(a.createdAt) }, { header: "Who", cell: (a) => a.userName || "—" },
        { header: "Action", cell: (a) => <Badge tone="blue">{a.action}</Badge> }, { header: "Record", cell: (a) => `${a.entity}${a.entityId ? ` #${a.entityId}` : ""}` },
        { header: "Detail", cell: (a) => <span className="wrap">{a.detail}</span> }, { header: "IP", cell: (a) => a.ip }]} />
    </Panel>}

    {editing && <Modal title={editing === "new" ? "New account" : `Edit ${editing.fullName}`} subtitle={role === "parent" ? "Parents see only the children linked by admission number." : undefined} onClose={() => setEditing(null)}>
      <form className="form-grid" onSubmit={(e) => void save(e)}>
        <Field label="Full name"><input name="fullName" required maxLength={120} defaultValue={editingUser?.fullName ?? ""} /></Field>
        {editing === "new" && <Field label="Email (used to sign in)"><input name="email" type="email" required /></Field>}
        <Field label="Role"><Select value={role} onChange={(v) => setRole(v as Role)} options={ROLES.map((r) => ({ value: r, label: capitalize(r) }))} /></Field>
        {role === "parent" && <Field label="Children's admission numbers (comma separated)"><input name="admissionNos" defaultValue={editingUser?.children.map((c) => c.admissionNo).join(", ") ?? ""} placeholder="e.g. 2026/014, 2026/015" /></Field>}
        <Field label={editing === "new" ? "Temporary password" : "New password (leave blank to keep)"}><input type="text" minLength={password ? 10 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} required={editing === "new"} autoComplete="off" /></Field>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setPassword(randomPassword())}>Generate password</button><button type="button" className="button button-secondary" onClick={() => setEditing(null)}>Cancel</button><button className="button button-primary">Save account</button></div>
      </form></Modal>}
  </>;
}
