import { useState, type FormEvent } from "react";
import { addDays, currency, money, todayISO, useApp, useLoad } from "../api";
import { DataTable, Field, Modal, Panel, Select, Tabs } from "../ui";
import type { Student } from "./Students";

/** Transport and Boarding work the same way: groups (routes / dorms), students placed in a group, and a fee that can be billed per term. */
type Group = { id: number; name: string; feeCents: number; studentCount?: number; occupied?: number; capacity?: number; description?: string; vehicleReg?: string; driverName?: string; driverPhone?: string; gender?: string };
type Placement = { studentId: number; admissionNo: string; firstName: string; lastName: string; className: string; group: string; groupId: number; detail: string };

type Config = {
  module: "transport" | "boarding"; title: string; noun: string; groupNoun: string; groupsPath: string; groupsKey: string; studentsPath: string;
  assignPath: (id: number) => string; invoicePath: (id: number) => string; groupIdKey: string; detailKey: string; detailLabel: string; detailKeyOut: string; detailField: string;
};
const TRANSPORT: Config = { module: "transport", title: "Transport", noun: "route", groupNoun: "Route", groupsPath: "/transport/routes", groupsKey: "routes", studentsPath: "/transport/students",
  assignPath: (id) => `/transport/students/${id}`, invoicePath: (id) => `/transport/routes/${id}/invoice`, groupIdKey: "routeId", detailKey: "pickupPoint", detailLabel: "Pick-up point", detailKeyOut: "route", detailField: "pickupPoint" };
const BOARDING: Config = { module: "boarding", title: "Boarding", noun: "dorm", groupNoun: "Dorm", groupsPath: "/boarding/dorms", groupsKey: "dorms", studentsPath: "/boarding/students",
  assignPath: (id) => `/boarding/students/${id}`, invoicePath: (id) => `/boarding/dorms/${id}/invoice`, groupIdKey: "dormId", detailKey: "bedNo", detailLabel: "Bed no.", detailKeyOut: "dorm", detailField: "bedNo" };

export const TransportPage = () => <ServicePage cfg={TRANSPORT} />;
export const BoardingPage = () => <ServicePage cfg={BOARDING} />;

function ServicePage({ cfg }: { cfg: Config }) {
  const { api, can, notify, fail } = useApp();
  const canWrite = can(cfg.module, "write");
  const canBill = can("fees", "write");
  const tabs = [`${cfg.groupNoun}s`, "Students", `${cfg.title} fees`] as const;
  const [tab, setTab] = useState<string>(tabs[0]);
  const [modal, setModal] = useState<"group" | "place" | null>(null);
  const [billing, setBilling] = useState<Group | null>(null);
  const [filter, setFilter] = useState("");
  const isTransport = cfg.module === "transport";

  const groups = useLoad(() => api<Record<string, Group[]>>(cfg.groupsPath), []);
  const placements = useLoad(() => api<{ students: Record<string, unknown>[] }>(`${cfg.studentsPath}${filter ? `?${cfg.groupIdKey}=${filter}` : ""}`), [filter]);
  const students = useLoad(() => (canWrite ? api<{ students: Student[] }>("/students?status=active") : Promise.resolve(null)), [canWrite]);
  const list = groups.data?.[cfg.groupsKey] ?? [];
  const rows: Placement[] = (placements.data?.students ?? []).map((r) => ({ studentId: r.studentId as number, admissionNo: r.admissionNo as string, firstName: r.firstName as string, lastName: r.lastName as string, className: r.className as string, group: r[cfg.detailKeyOut] as string, groupId: r[cfg.groupIdKey] as number, detail: (r[cfg.detailKey] as string) || "" }));
  const reloadAll = () => { groups.reload(); placements.reload(); };

  async function createGroup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) || "");
    const feeCents = Math.round(Number(f.get("fee") || 0) * 100);
    const body = isTransport ? { name: text("name"), description: text("description"), vehicleReg: text("vehicleReg"), driverName: text("driverName"), driverPhone: text("driverPhone"), feeCents }
      : { name: text("name"), gender: text("gender") || "mixed", capacity: Number(f.get("capacity")), feeCents };
    try { await api(cfg.groupsPath, { method: "POST", body }); notify(`${cfg.groupNoun} added.`); setModal(null); groups.reload(); } catch (reason) { fail(reason); }
  }
  async function place(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try { await api(cfg.assignPath(Number(f.get("student"))), { method: "PUT", body: { [cfg.groupIdKey]: Number(f.get("group")), [cfg.detailField]: String(f.get("detail") || "") } }); notify("Student placed."); setModal(null); reloadAll(); } catch (reason) { fail(reason); }
  }
  async function remove(r: Placement) {
    if (!window.confirm(`Remove ${r.firstName} ${r.lastName} from ${r.group}?`)) return;
    try { await api(cfg.assignPath(r.studentId), { method: "PUT", body: { [cfg.groupIdKey]: null } }); notify("Student removed."); reloadAll(); } catch (reason) { fail(reason); }
  }
  async function bill(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!billing) return;
    const f = new FormData(e.currentTarget);
    try { const r = await api<{ created: number }>(cfg.invoicePath(billing.id), { method: "POST", body: { term: String(f.get("term")), year: Number(f.get("year")), dueDate: String(f.get("dueDate")) } }); notify(`${r.created} invoice${r.created === 1 ? "" : "s"} created.`); setBilling(null); groups.reload(); } catch (reason) { fail(reason); }
  }

  return <>
    <Tabs tabs={tabs} value={tab} onChange={setTab} />
    {tab === tabs[0] && <Panel title={`${cfg.title} ${cfg.noun}s`} actions={canWrite && <button className="button button-primary" onClick={() => setModal("group")}>＋ New {cfg.noun}</button>}>
      <DataTable rows={list} rowKey={(g) => g.id} empty={`No ${cfg.noun}s yet.`} cols={isTransport ? [
        { header: "Route", cell: (g) => <div><strong>{g.name}</strong><small>{g.description}</small></div> },
        { header: "Vehicle", cell: (g) => g.vehicleReg || "—" }, { header: "Driver", cell: (g) => <div>{g.driverName || "—"}<small>{g.driverPhone}</small></div> },
        { header: "Students", right: true, cell: (g) => g.studentCount }, { header: "Fee / term", right: true, cell: (g) => money(g.feeCents) },
      ] : [
        { header: "Dorm", cell: (g) => <strong>{g.name}</strong> }, { header: "For", cell: (g) => g.gender },
        { header: "Occupancy", right: true, cell: (g) => `${g.occupied}/${g.capacity}` }, { header: "Fee / term", right: true, cell: (g) => money(g.feeCents) },
      ]} />
    </Panel>}

    {tab === tabs[1] && <Panel title={`Students using ${cfg.module}`} subtitle={`${rows.length} student${rows.length === 1 ? "" : "s"}`}
      actions={<><div className="select-wrap"><Select value={filter} onChange={setFilter} placeholder={`All ${cfg.noun}s`} options={list.map((g) => ({ value: g.id, label: g.name }))} /></div>{canWrite && <button className="button button-primary" onClick={() => setModal("place")}>＋ Add student</button>}</>}>
      <DataTable rows={rows} rowKey={(r) => r.studentId} empty="No students placed yet." cols={[
        { header: "Student", cell: (r) => <div><strong>{r.firstName} {r.lastName}</strong><small>{r.admissionNo} · {r.className}</small></div> },
        { header: cfg.groupNoun, cell: (r) => r.group }, { header: cfg.detailLabel, cell: (r) => r.detail || "—" },
        { header: "", cell: (r) => canWrite ? <button className="small-action" onClick={() => void remove(r)}>Remove</button> : null }]} />
    </Panel>}

    {tab === tabs[2] && <Panel title={`${cfg.title} fees`} subtitle={`Bill the ${cfg.noun} fee to every student in it. Each student is billed once per term.`}>
      <DataTable rows={list} rowKey={(g) => g.id} empty={`No ${cfg.noun}s yet.`} cols={[
        { header: cfg.groupNoun, cell: (g) => <strong>{g.name}</strong> }, { header: "Students", right: true, cell: (g) => (isTransport ? g.studentCount : g.occupied) },
        { header: "Fee / term", right: true, cell: (g) => money(g.feeCents) },
        { header: "", cell: (g) => canBill ? <button className="small-action" disabled={g.feeCents <= 0} title={g.feeCents <= 0 ? "Set a fee first" : ""} onClick={() => setBilling(g)}>Bill this term</button> : null }]} />
    </Panel>}

    {modal === "group" && <Modal title={`New ${cfg.noun}`} onClose={() => setModal(null)}>
      <form className="form-grid" onSubmit={(e) => void createGroup(e)}>
        <Field label="Name"><input name="name" required maxLength={80} placeholder={isTransport ? "e.g. Route A – Rongai" : "e.g. Kilimanjaro Dorm"} /></Field>
        {isTransport ? <>
          <Field label="Description / stops"><input name="description" maxLength={200} /></Field>
          <div className="field-pair"><Field label="Vehicle reg."><input name="vehicleReg" maxLength={20} /></Field><Field label={`Fee per term (${currency})`}><input name="fee" type="number" min="0" step="0.01" /></Field></div>
          <div className="field-pair"><Field label="Driver"><input name="driverName" maxLength={80} /></Field><Field label="Driver phone"><input name="driverPhone" type="tel" maxLength={30} /></Field></div>
        </> : <>
          <div className="field-pair"><Field label="For"><Select name="gender" value="mixed" options={[{ value: "boys", label: "Boys" }, { value: "girls", label: "Girls" }, { value: "mixed", label: "Mixed" }]} /></Field><Field label="Capacity (beds)"><input name="capacity" type="number" min="1" required /></Field></div>
          <Field label={`Boarding fee per term (${currency})`}><input name="fee" type="number" min="0" step="0.01" /></Field>
        </>}
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Save</button></div>
      </form></Modal>}

    {modal === "place" && <Modal title={`Add a student to a ${cfg.noun}`} onClose={() => setModal(null)}>
      <form className="form-grid" onSubmit={(e) => void place(e)}>
        <Field label="Student"><Select name="student" required placeholder="Select a student" options={(students.data?.students ?? []).map((s) => ({ value: s.id, label: `${s.admissionNo} · ${s.firstName} ${s.lastName}` }))} /></Field>
        <div className="field-pair"><Field label={cfg.groupNoun}><Select name="group" required placeholder="Select" options={list.map((g) => ({ value: g.id, label: g.name }))} /></Field><Field label={cfg.detailLabel}><input name="detail" maxLength={120} /></Field></div>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Save</button></div>
      </form></Modal>}

    {billing && <Modal title={`Bill ${billing.name}`} subtitle={`${money(billing.feeCents)} per student`} onClose={() => setBilling(null)}>
      <form className="form-grid" onSubmit={(e) => void bill(e)}>
        <div className="field-pair"><Field label="Term"><Select name="term" value="Term 1" options={["Term 1", "Term 2", "Term 3"].map((t) => ({ value: t, label: t }))} /></Field><Field label="Year"><input name="year" type="number" required defaultValue={new Date().getFullYear()} /></Field></div>
        <Field label="Due date"><input name="dueDate" type="date" required defaultValue={addDays(todayISO(), 30)} /></Field>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setBilling(null)}>Cancel</button><button className="button button-primary">Create invoices</button></div>
      </form></Modal>}
  </>;
}
