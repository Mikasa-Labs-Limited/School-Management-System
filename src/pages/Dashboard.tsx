import type { CSSProperties } from "react";
import { dateLabel, dateTimeLabel, money, useApp, useLoad } from "../api";
import { DataTable, Panel, StatCard } from "../ui";

type Dash = {
  students: { active: number; applicants: number; boys: number; girls: number; boarders: number; onTransport: number };
  attendance: { today: { present: number; absent: number; late: number }; trend: { date: string; rate: number }[] };
  fees: { billedCents: number; collectedCents: number; outstandingCents: number; arrearsCents: number; collectionRate: number; collectedThisMonthCents: number;
    topArrears: { studentId: number; admissionNo: string; firstName: string; lastName: string; className: string; guardianPhone: string; arrearsCents: number }[] };
  exams: { latest: { id: number; name: string; term: string; year: number } | null; classMeans: { className: string; mean: number }[] };
  library: { open: number; overdue: number }; classes: number; announcements: { id: number; title: string; createdAt: string }[];
};
type Summary = { students: number; presentToday: number; absentToday: number; lateToday: number; outstandingCents: number };

export default function DashboardPage({ go }: { go: (page: string) => void }) {
  const { api, can, user } = useApp();
  const full = can("dashboard", "read");
  const d = useLoad(() => (full ? api<Dash>("/dashboard") : Promise.resolve(null)), [full]);
  const s = useLoad(() => (!full ? api<Summary>("/summary") : Promise.resolve(null)), [full]);

  if (!full) {
    const x = s.data;
    return <div className="stats-grid">
      <StatCard label="Enrolled students" value={String(x?.students ?? 0)} icon="▤" tone="blue" />
      <StatCard label="Present today" value={String(x?.presentToday ?? 0)} detail={`${x?.absentToday ?? 0} absent · ${x?.lateToday ?? 0} late`} icon="✓" tone="green" />
      {can("fees", "read") && <StatCard label="Fees outstanding" value={money(x?.outstandingCents ?? 0)} icon="◉" tone="amber" />}
    </div>;
  }
  if (!d.data) return <div className="table-empty">{d.loading ? "Loading dashboard…" : "Dashboard unavailable."}</div>;
  const { students, attendance, fees, exams, library } = d.data;
  const t = attendance.today;
  const marked = t.present + t.absent + t.late;
  const rate = marked ? Math.round(((t.present + t.late) / marked) * 100) : 0;

  return <>
    <div className="stats-grid">
      <StatCard label="Enrolled students" value={students.active.toLocaleString()} detail={`${students.boys} boys · ${students.girls} girls${students.applicants ? ` · ${students.applicants} applicants` : ""}`} icon="▤" tone="blue" />
      <StatCard label="Attendance today" value={marked ? `${rate}%` : "—"} detail={marked ? `${t.present} present · ${t.late} late · ${t.absent} absent` : "Register not taken yet"} icon="✓" tone="green" />
      <StatCard label="Fees collected" value={money(fees.collectedCents)} detail={`${fees.collectionRate}% of ${money(fees.billedCents)} billed`} icon="◉" tone="purple" />
      <StatCard label="Outstanding / overdue" value={money(fees.outstandingCents)} detail={`${money(fees.arrearsCents)} past due`} icon="!" tone="amber" />
    </div>
    <div className="overview-grid">
      <section className="panel attendance-panel">
        <div className="panel-heading"><div><p className="eyebrow">LAST 7 DAYS</p><h2>Attendance trend</h2></div><button className="text-button" onClick={() => go("Attendance")}>Open register →</button></div>
        {attendance.trend.length ? <div className="bars" role="img" aria-label="Attendance rate per day">{attendance.trend.map((p) => <div key={p.date} className="bar-col"><div className="bar" style={{ "--h": `${p.rate}%` } as CSSProperties} title={`${p.rate}%`} /><small>{p.rate}%</small><small>{dateLabel(p.date).slice(0, 6)}</small></div>)}</div> : <div className="table-empty">No attendance recorded in the last 7 days.</div>}
      </section>
      <section className="panel quick-panel">
        <div className="panel-heading"><div><p className="eyebrow">THIS TERM</p><h2>School at a glance</h2></div></div>
        <ul className="glance">
          <li><span>Classes</span><strong>{d.data.classes}</strong></li><li><span>Boarders</span><strong>{students.boarders}</strong></li><li><span>On school transport</span><strong>{students.onTransport}</strong></li>
          <li><span>Collected this month</span><strong>{money(fees.collectedThisMonthCents)}</strong></li><li><span>Library loans open / overdue</span><strong>{library.open} / {library.overdue}</strong></li>
        </ul>
      </section>
    </div>
    <div className="overview-grid">
      <Panel title="Biggest fee arrears" actions={<button className="text-button" onClick={() => go("Fees")}>View fees →</button>}>
        <DataTable rows={fees.topArrears} rowKey={(r) => r.studentId} empty="No arrears. 🎉" cols={[{ header: "Student", cell: (r) => <div><strong>{r.firstName} {r.lastName}</strong><small>{r.admissionNo} · {r.className}</small></div> }, { header: "Arrears", right: true, cell: (r) => <strong>{money(r.arrearsCents)}</strong> }]} />
      </Panel>
      <Panel title={exams.latest ? `Performance — ${exams.latest.name}` : "Academic performance"} subtitle={exams.latest ? `${exams.latest.term} ${exams.latest.year} · mean % by class` : undefined} actions={<button className="text-button" onClick={() => go("Exams & CBC")}>Open exams →</button>}>
        <DataTable rows={exams.classMeans} rowKey={(r) => r.className} empty="No marks entered yet." cols={[{ header: "Class", cell: (r) => r.className }, { header: "Mean", right: true, cell: (r) => <strong>{r.mean}%</strong> }]} />
      </Panel>
    </div>
    {d.data.announcements.length > 0 && <Panel title="Latest announcements"><DataTable rows={d.data.announcements} rowKey={(a) => a.id} cols={[{ header: "Title", cell: (a) => a.title }, { header: "Posted", cell: (a) => dateTimeLabel(a.createdAt) }]} /></Panel>}
    <p className="register-footnote">Signed in as {user.name} ({user.role}).</p>
  </>;
}
