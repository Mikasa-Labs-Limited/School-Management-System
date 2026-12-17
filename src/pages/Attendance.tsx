import { useEffect, useMemo, useState } from "react";
import { todayISO, useApp, useLoad, type ClassRow } from "../api";
import { Badge, Panel, Select } from "../ui";

type Status = "present" | "absent" | "late" | null;
type Row = { studentId: number; admissionNo: string; firstName: string; lastName: string; className: string; status: Status };

export default function AttendancePage() {
  const { api, can, notify, fail } = useApp();
  const canMark = can("attendance", "write");
  const [date, setDate] = useState(todayISO());
  const [classId, setClassId] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const classes = useLoad(() => api<{ classes: ClassRow[] }>("/classes"), []);
  const data = useLoad(() => api<{ attendance: Row[] }>(`/attendance?date=${date}&classId=${classId}`), [date, classId]);
  useEffect(() => { setRows(data.data?.attendance ?? []); }, [data.data]);

  const counts = useMemo(() => ({
    present: rows.filter((r) => r.status === "present").length,
    absent: rows.filter((r) => r.status === "absent").length,
    late: rows.filter((r) => r.status === "late").length,
    unmarked: rows.filter((r) => !r.status).length,
  }), [rows]);

  const set = (id: number, status: Status) => setRows((cur) => cur.map((r) => (r.studentId === id ? { ...r, status } : r)));
  const markAll = (status: Status) => setRows((cur) => cur.map((r) => (r.status ? r : { ...r, status })));

  async function save() {
    const records = rows.filter((r) => r.status).map((r) => ({ studentId: r.studentId, status: r.status }));
    if (!records.length) { fail(new Error("Mark at least one student before saving.")); return; }
    try { await api("/attendance", { method: "PUT", body: { date, records } }); notify(`Attendance saved for ${records.length} student${records.length === 1 ? "" : "s"}.`); data.reload(); } catch (reason) { fail(reason); }
  }

  return <Panel title="Daily attendance register" subtitle="Pick a class and date. Unmarked students are left unchanged when you save."
    actions={<>
      <div className="select-wrap"><Select value={classId} onChange={setClassId} placeholder="All classes" options={(classes.data?.classes ?? []).map((c) => ({ value: c.id, label: c.name }))} /></div>
      <label className="date-field"><span>DATE</span><input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} /></label>
      {canMark && <><button className="button button-secondary" onClick={() => markAll("present")}>Mark rest present</button><button className="button button-primary" onClick={() => void save()}>Save attendance</button></>}
    </>}>
    <div className="attendance-summary"><div><i className="legend-dot green-dot" /><span>Present</span><strong>{counts.present}</strong></div><div><i className="legend-dot red-dot" /><span>Absent</span><strong>{counts.absent}</strong></div><div><i className="legend-dot amber-dot" /><span>Late</span><strong>{counts.late}</strong></div><div><span>Not marked</span><strong>{counts.unmarked}</strong></div><span className="attendance-total">{rows.length} students</span></div>
    <div className="table-wrap"><table className="register-table"><thead><tr><th>STUDENT</th><th>ADMISSION NO.</th><th>CLASS</th><th>STATUS</th></tr></thead><tbody>
      {rows.map((r) => <tr key={r.studentId}>
        <td><div className="student-cell"><div className="student-avatar">{r.firstName[0]}{r.lastName[0]}</div><strong>{r.firstName} {r.lastName}</strong></div></td>
        <td><span className="admission-pill">{r.admissionNo}</span></td><td>{r.className}</td>
        <td>{canMark ? <div className="status-picker">{(["present", "absent", "late"] as const).map((s) => <button key={s} className={`status-option ${r.status === s ? `selected ${s}` : ""}`} onClick={() => set(r.studentId, s)}>{s[0].toUpperCase() + s.slice(1)}</button>)}</div>
          : <Badge tone={r.status === "present" ? "green" : r.status === "absent" ? "red" : r.status === "late" ? "amber" : "grey"}>{r.status ?? "not marked"}</Badge>}</td>
      </tr>)}
    </tbody></table></div>
    {!rows.length && <div className="table-empty">{data.loading ? "Loading…" : "No students found for this class."}</div>}
    <p className="register-footnote">Tip: to alert parents of absent students, open <strong>Communication</strong> and send to “Absent today”.</p>
  </Panel>;
}
