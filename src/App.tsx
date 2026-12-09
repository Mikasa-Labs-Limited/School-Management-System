import { useCallback, useEffect, useMemo, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import mikasaLogoDark from "./assets/mikasa-labs-dark.png";
import mikasaLogoLight from "./assets/mikasa-labs-light.png";

type Role = "admin" | "principal" | "teacher" | "finance";
type User = { id: number; email: string; name: string; role: Role };
type Student = {
  id: number;
  admissionNo: string;
  firstName: string;
  lastName: string;
  grade: string;
  className: string;
  guardianName: string;
  guardianPhone: string;
  enrolledOn: string;
};
type Invoice = {
  id: number;
  description: string;
  amountCents: number;
  dueDate: string;
  admissionNo: string;
  firstName: string;
  lastName: string;
  paidCents: number;
};
type AttendanceRecord = {
  studentId: number;
  admissionNo: string;
  firstName: string;
  lastName: string;
  className: string;
  status: "present" | "absent" | "late" | null;
};
type Summary = { students: number; presentToday: number; absentToday: number; outstandingCents: number };
type Page = "Overview" | "Students" | "Attendance" | "Fees & billing";

const currency = import.meta.env.VITE_CURRENCY || "KES";
const localDate = new Date();
const today = `${localDate.getFullYear()}-${String(localDate.getMonth() + 1).padStart(2, "0")}-${String(localDate.getDate()).padStart(2, "0")}`;
const emptySummary: Summary = { students: 0, presentToday: 0, absentToday: 0, outstandingCents: 0 };

function money(cents: number) {
  return new Intl.NumberFormat("en", { style: "currency", currency, maximumFractionDigits: 0 }).format(cents / 100);
}

function dateLabel(date: string) {
  if (!date) return "—";
  return new Date(`${date.slice(0, 10)}T00:00:00`).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" });
}

async function api<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...init?.headers,
    },
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "The request could not be completed.");
  return result as T;
}

function App() {
  const [token, setToken] = useState(() => localStorage.getItem("mikasa-token") || "");
  const [user, setUser] = useState<User | null>(() => {
    try {
      const saved = localStorage.getItem("mikasa-user");
      return saved ? JSON.parse(saved) as User : null;
    } catch {
      return null;
    }
  });
  const [page, setPage] = useState<Page>("Overview");
  const [students, setStudents] = useState<Student[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [summary, setSummary] = useState<Summary>(emptySummary);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [attendanceDate, setAttendanceDate] = useState(today);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [modal, setModal] = useState<"student" | "invoice" | null>(null);
  const [paymentInvoice, setPaymentInvoice] = useState<number | null>(null);

  const canManageStudents = user?.role === "admin" || user?.role === "principal";
  const canManageFees = user?.role === "admin" || user?.role === "finance";
  const canMarkAttendance = ["admin", "principal", "teacher"].includes(user?.role || "");

  const loadSummary = useCallback(async () => {
    const data = await api<Summary>("/summary", token);
    setSummary(data);
  }, [token]);

  const loadStudents = useCallback(async () => {
    const data = await api<{ students: Student[] }>(`/students?search=${encodeURIComponent(search)}`, token);
    setStudents(data.students);
  }, [search, token]);

  const loadInvoices = useCallback(async () => {
    const data = await api<{ invoices: Invoice[] }>("/invoices", token);
    setInvoices(data.invoices);
  }, [token]);

  const loadAttendance = useCallback(async () => {
    const data = await api<{ attendance: AttendanceRecord[] }>(`/attendance?date=${attendanceDate}`, token);
    setAttendance(data.attendance);
  }, [attendanceDate, token]);

  const refresh = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const tasks = [loadSummary()];
      if (user?.role !== "finance") tasks.push(loadStudents());
      await Promise.all(tasks);
      if (user?.role === "admin" || user?.role === "principal" || user?.role === "finance") await loadInvoices();
      if (page === "Attendance") await loadAttendance();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Could not load school data.";
      setError(message);
      if (message.includes("Session is invalid") || message.includes("Authentication required")) signOut();
    } finally {
      setLoading(false);
    }
  }, [loadAttendance, loadInvoices, loadStudents, loadSummary, page, user?.role]);

  useEffect(() => {
    if (token) void refresh();
  }, [token, refresh]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function signOut() {
    localStorage.removeItem("mikasa-token");
    localStorage.removeItem("mikasa-user");
    setToken("");
    setUser(null);
  }

  function signedIn(nextToken: string, nextUser: User) {
    localStorage.setItem("mikasa-token", nextToken);
    localStorage.setItem("mikasa-user", JSON.stringify(nextUser));
    setToken(nextToken);
    setUser(nextUser);
    setError("");
  }

  if (!token || !user) return <Login onSignedIn={signedIn} />;

  async function submitStudent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = Object.fromEntries(form.entries());
    try {
      await api("/students", token, { method: "POST", body: JSON.stringify(payload) });
      setModal(null);
      setNotice("Student record added.");
      await Promise.all([loadStudents(), loadSummary()]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Student could not be added.");
    }
  }

  async function saveAttendance() {
    const records = attendance
      .filter((record) => record.status)
      .map(({ studentId, status }) => ({ studentId, status }));
    if (!records.length) {
      setError("Mark at least one student before saving attendance.");
      return;
    }
    try {
      await api("/attendance", token, { method: "PUT", body: JSON.stringify({ date: attendanceDate, records }) });
      setNotice(`Attendance saved for ${records.length} student${records.length === 1 ? "" : "s"}.`);
      await Promise.all([loadAttendance(), loadSummary()]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Attendance could not be saved.");
    }
  }

  async function submitInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = {
      studentId: Number(form.get("studentId")),
      description: String(form.get("description") || ""),
      amountCents: Math.round(Number(form.get("amount")) * 100),
      dueDate: String(form.get("dueDate") || ""),
    };
    try {
      await api("/invoices", token, { method: "POST", body: JSON.stringify(payload) });
      setModal(null);
      setNotice("Invoice created.");
      await Promise.all([loadInvoices(), loadSummary()]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Invoice could not be created.");
    }
  }

  async function submitPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!paymentInvoice) return;
    const form = new FormData(event.currentTarget);
    const payload = {
      amountCents: Math.round(Number(form.get("amount")) * 100),
      reference: String(form.get("reference") || ""),
    };
    try {
      await api(`/invoices/${paymentInvoice}/payments`, token, { method: "POST", body: JSON.stringify(payload) });
      setPaymentInvoice(null);
      setNotice("Payment recorded.");
      await Promise.all([loadInvoices(), loadSummary()]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Payment could not be recorded.");
    }
  }

  const nav: Page[] = user.role === "finance"
    ? ["Overview", "Fees & billing"]
    : user.role === "teacher"
      ? ["Overview", "Students", "Attendance"]
      : ["Overview", "Students", "Attendance", "Fees & billing"];
  const attendanceCounts = useMemo(() => ({
    present: attendance.filter((record) => record.status === "present").length,
    absent: attendance.filter((record) => record.status === "absent").length,
    late: attendance.filter((record) => record.status === "late").length,
  }), [attendance]);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-lockup">
          <img className="brand-lockup-logo" src={mikasaLogoLight} alt="Mikasa Labs Limited" />
          <strong className="brand-product-name">School Management System</strong>
        </div>
        <div className="school-switcher"><div className="school-avatar">SW</div><div><strong>School workspace</strong><small>Academic year 2026</small></div><span className="chevron">⌄</span></div>
        <p className="nav-label">WORKSPACE</p>
        <nav className="main-nav" aria-label="Main navigation">
          {nav.map((item, index) => (
            <button key={item} className={`nav-item ${page === item ? "active" : ""}`} onClick={() => { setPage(item); setError(""); }}>
              <span className="nav-icon">{["⌂", "▤", "◷", "◉"][index]}</span>{item}
              {item === "Attendance" && summary.absentToday > 0 && <span className="nav-count">{summary.absentToday}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-note"><span className="note-dot" /><div><strong>Mikasa Labs Limited</strong><small>Technology without limits</small></div></div>
          <button className="profile-button" onClick={signOut}>
            <div className="user-avatar">{user.name.split(" ").map((word) => word[0]).slice(0, 2).join("")}</div>
            <div className="profile-copy"><strong>{user.name}</strong><small>{user.role}</small></div>
            <span className="logout-icon">↪</span>
          </button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb">School <span>/</span> <strong>{page}</strong></div>
          <div className="topbar-right"><span className="today-label">{new Date().toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long" })}</span><div className="top-avatar">{user.name.split(" ").map((word) => word[0]).slice(0, 2).join("")}</div></div>
        </header>
        <section className="page-content">
          <div className="welcome-row">
            <div><p className="eyebrow">{page === "Overview" ? "YOUR SCHOOL AT A GLANCE" : "SCHOOL WORKSPACE"}</p><h1>{page === "Overview" ? `Good day, ${user.name.split(" ")[0]}` : page}</h1><p className="page-subtitle">{page === "Overview" ? "Here’s what’s happening across your school today." : pageDescription(page)}</p></div>
            <div className="header-actions">
              <button className="icon-button" aria-label="Refresh data" onClick={() => void refresh()}>↻</button>
              {page === "Students" && canManageStudents && <button className="button button-primary" onClick={() => setModal("student")}><span>＋</span> Add student</button>}
              {page === "Fees & billing" && canManageFees && <button className="button button-primary" onClick={() => setModal("invoice")}><span>＋</span> New invoice</button>}
            </div>
          </div>

          {error && <div className="alert alert-error" role="alert"><span>!</span>{error}<button onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
          {notice && <div className="alert alert-success" role="status"><span>✓</span>{notice}<button onClick={() => setNotice("")} aria-label="Dismiss message">×</button></div>}

          {page === "Overview" && <Overview summary={summary} attendance={attendanceCounts} students={students} invoices={invoices} onNavigate={setPage} />}
          {page === "Students" && <StudentsPage students={students} search={search} setSearch={setSearch} loading={loading} canManage={canManageStudents} onAdd={() => setModal("student")} />}
          {page === "Attendance" && (
            <AttendancePage
              records={attendance}
              date={attendanceDate}
              setDate={setAttendanceDate}
              counts={attendanceCounts}
              canMark={canMarkAttendance}
              onChange={(studentId, status) => setAttendance((current) => current.map((record) => record.studentId === studentId ? { ...record, status } : record))}
              onSave={() => void saveAttendance()}
            />
          )}
          {page === "Fees & billing" && <FeesPage invoices={invoices} canManage={canManageFees} onInvoice={() => setModal("invoice")} onPay={(id) => setPaymentInvoice(id)} />}
          {loading && <div className="loading-indicator">Updating school records…</div>}
          <footer className="page-footer"><span>School Management System</span><span>Keep student information private and secure.</span></footer>
        </section>
      </main>

      {modal === "student" && <Modal title="Add a student" subtitle="Create a student profile and assign their class." onClose={() => setModal(null)}>
        <form className="form-grid" onSubmit={(event) => void submitStudent(event)}>
          <Field label="Admission number"><input name="admissionNo" required maxLength={30} placeholder="e.g. SS-2026-014" /></Field>
          <div className="field-pair"><Field label="First name"><input name="firstName" required maxLength={80} /></Field><Field label="Last name"><input name="lastName" required maxLength={80} /></Field></div>
          <div className="field-pair"><Field label="Grade / level"><input name="grade" required placeholder="e.g. Grade 8" /></Field><Field label="Class / stream"><input name="className" required placeholder="e.g. 8 East" /></Field></div>
          <Field label="Parent / guardian name"><input name="guardianName" required maxLength={120} /></Field>
          <Field label="Guardian phone"><input name="guardianPhone" type="tel" maxLength={30} placeholder="Optional" /></Field>
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Save student</button></div>
        </form>
      </Modal>}
      {modal === "invoice" && <Modal title="Create an invoice" subtitle="Add a fee invoice to a student's account." onClose={() => setModal(null)}>
        <form className="form-grid" onSubmit={(event) => void submitInvoice(event)}>
          <Field label="Student"><select name="studentId" required defaultValue=""><option value="" disabled>Select a student</option>{students.map((student) => <option key={student.id} value={student.id}>{student.admissionNo} · {student.firstName} {student.lastName}</option>)}</select></Field>
          <Field label="Fee description"><input name="description" required maxLength={120} placeholder="e.g. Term 1 tuition" /></Field>
          <div className="field-pair"><Field label={`Amount (${currency})`}><input name="amount" type="number" min="0.01" step="0.01" required /></Field><Field label="Due date"><input name="dueDate" type="date" required /></Field></div>
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Create invoice</button></div>
        </form>
      </Modal>}
      {paymentInvoice !== null && <Modal title="Record a payment" subtitle="Record a full or partial fee payment." onClose={() => setPaymentInvoice(null)}>
        <form className="form-grid" onSubmit={(event) => void submitPayment(event)}>
          <Field label={`Payment amount (${currency})`}><input name="amount" type="number" min="0.01" step="0.01" required autoFocus /></Field>
          <Field label="Receipt / transaction reference"><input name="reference" maxLength={80} placeholder="Optional" /></Field>
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setPaymentInvoice(null)}>Cancel</button><button className="button button-primary">Save payment</button></div>
        </form>
      </Modal>}
    </div>
  );
}

function pageDescription(page: Page) {
  if (page === "Students") return "Manage admissions, class placement, and guardian contacts.";
  if (page === "Attendance") return "Record and review daily student attendance.";
  if (page === "Fees & billing") return "Track invoices, partial payments, and outstanding balances.";
  return "A clear view of school operations.";
}

function Login({ onSignedIn }: { onSignedIn: (token: string, user: User) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Sign in failed.");
      onSignedIn(result.token as string, result.user as User);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to connect. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="login-screen">
    <div className="login-decoration"><div className="login-orbit orbit-one" /><div className="login-orbit orbit-two" /><div className="login-decoration-content"><img className="mikasa-logo" src={mikasaLogoDark} alt="Mikasa Labs Limited — Technology Without Limits" /><h2>Every school day,<br />a little more organized.</h2><p>One calm place to manage the details that help students thrive.</p><div className="login-decoration-foot"><span>01</span><div /><span>School operations, made clear</span></div></div></div>
    <main className="login-panel">
      <div className="mobile-brand"><img src={mikasaLogoLight} alt="Mikasa Labs Limited" /><strong>School Management System</strong></div>
      <div className="login-card"><p className="eyebrow">SCHOOL MANAGEMENT SYSTEM</p><h1>Sign in to your school</h1><p className="login-subtitle">Use your staff account to continue.</p>
        {error && <div className="alert alert-error" role="alert"><span>!</span>{error}</div>}
        <form className="login-form" onSubmit={(event) => void submit(event)}>
          <Field label="Work email"><input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@school.edu" /></Field>
          <Field label="Password"><input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" /></Field>
          <button className="button button-primary login-submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}<span>→</span></button>
        </form><p className="login-security"><span>●</span> Your school data is protected with secure sign-in.</p>
      </div>
      <div className="login-footer"><span>© {new Date().getFullYear()} Mikasa Labs Limited</span><span>Technology without limits</span></div>
    </main>
  </div>;
}

function Overview({ summary, attendance, students, invoices, onNavigate }: { summary: Summary; attendance: { present: number; absent: number; late: number }; students: Student[]; invoices: Invoice[]; onNavigate: (page: Page) => void }) {
  const marked = summary.presentToday + summary.absentToday + attendance.late;
  const attendanceRate = marked ? Math.round((summary.presentToday / marked) * 100) : 0;
  const outstanding = invoices.reduce((sum, invoice) => sum + Math.max(invoice.amountCents - invoice.paidCents, 0), 0);
  return <>
    <div className="stats-grid">
      <StatCard label="Enrolled students" value={summary.students.toLocaleString()} detail="Active student records" icon="▤" tone="blue" />
      <StatCard label="Present today" value={String(summary.presentToday)} detail={`${summary.absentToday} absent today`} icon="✓" tone="green" />
      <StatCard label="Attendance rate" value={`${attendanceRate}%`} detail={marked ? `${marked} students marked today` : "No attendance marked yet"} icon="◷" tone="purple" />
      <StatCard label="Fees outstanding" value={money(outstanding || summary.outstandingCents)} detail="Across recorded invoices" icon="◉" tone="amber" />
    </div>
    <div className="overview-grid">
      <section className="panel attendance-panel">
        <div className="panel-heading"><div><p className="eyebrow">DAILY REGISTER</p><h2>Attendance snapshot</h2></div><button className="text-button" onClick={() => onNavigate("Attendance")}>Open register <span>→</span></button></div>
        <div className="attendance-visual">
          <div className="ring-chart" style={{ "--rate": `${attendanceRate}%` } as CSSProperties}><div><strong>{attendanceRate}%</strong><small>present</small></div></div>
          <div className="attendance-legend"><div><i className="legend-dot green-dot" /><span>Present</span><strong>{summary.presentToday}</strong></div><div><i className="legend-dot red-dot" /><span>Absent</span><strong>{summary.absentToday}</strong></div><div><i className="legend-dot amber-dot" /><span>Late</span><strong>{attendance.late}</strong></div></div>
        </div>
        <div className="panel-bottom-note"><span className="soft-icon">◷</span><span>Attendance updates as teachers complete the daily register.</span></div>
      </section>
      <section className="panel quick-panel">
        <div className="panel-heading"><div><p className="eyebrow">QUICK ACCESS</p><h2>What would you like to do?</h2></div></div>
        <button className="quick-action" onClick={() => onNavigate("Students")}><span className="quick-icon quick-blue">＋</span><span><strong>Manage students</strong><small>View profiles and class lists</small></span><b>→</b></button>
        <button className="quick-action" onClick={() => onNavigate("Attendance")}><span className="quick-icon quick-green">✓</span><span><strong>Take attendance</strong><small>Mark today’s class register</small></span><b>→</b></button>
        <button className="quick-action" onClick={() => onNavigate("Fees & billing")}><span className="quick-icon quick-amber">◉</span><span><strong>Review fees</strong><small>Invoices and payment balances</small></span><b>→</b></button>
      </section>
    </div>
    <section className="panel recent-panel">
      <div className="panel-heading"><div><p className="eyebrow">SCHOOL DIRECTORY</p><h2>Recently enrolled students</h2></div><button className="text-button" onClick={() => onNavigate("Students")}>View all <span>→</span></button></div>
      <StudentTable students={students.slice(0, 5)} compact />
    </section>
  </>;
}

function StatCard({ label, value, detail, icon, tone }: { label: string; value: string; detail: string; icon: string; tone: string }) {
  return <article className="stat-card"><div className={`stat-icon ${tone}`}>{icon}</div><p className="stat-label">{label}</p><div className="stat-value">{value}</div><p className="stat-detail">{detail}</p></article>;
}

function StudentsPage({ students, search, setSearch, loading, canManage, onAdd }: { students: Student[]; search: string; setSearch: (value: string) => void; loading: boolean; canManage: boolean; onAdd: () => void }) {
  return <section className="panel list-panel">
    <div className="list-toolbar"><div><h2>Student directory</h2><p>{students.length} student{students.length === 1 ? "" : "s"} shown</p></div><div className="toolbar-actions"><label className="search-field"><span>⌕</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search students…" aria-label="Search students" /></label>{canManage && <button className="button button-primary mobile-add" onClick={onAdd}>＋ Add student</button>}</div></div>
    {loading && !students.length ? <div className="empty-state">Loading student directory…</div> : <StudentTable students={students} />}
    {!students.length && !loading && <div className="empty-state"><div className="empty-icon">▤</div><strong>No student records yet</strong><span>Add the first student record to get started.</span>{canManage && <button className="button button-primary" onClick={onAdd}>＋ Add student</button>}</div>}
  </section>;
}

function StudentTable({ students, compact = false }: { students: Student[]; compact?: boolean }) {
  if (!students.length) return <div className="table-empty">No student records to display.</div>;
  return <div className="table-wrap"><table><thead><tr><th>STUDENT</th><th>ADMISSION NO.</th><th>GRADE / CLASS</th><th>PARENT / GUARDIAN</th>{!compact && <th>ENROLLED</th>}</tr></thead><tbody>
    {students.map((student) => <tr key={student.id}><td><div className="student-cell"><div className="student-avatar">{student.firstName[0]}{student.lastName[0]}</div><div><strong>{student.firstName} {student.lastName}</strong><small>{student.guardianPhone || "No phone recorded"}</small></div></div></td><td><span className="admission-pill">{student.admissionNo}</span></td><td><strong className="class-name">{student.grade}</strong><small className="class-sub">{student.className}</small></td><td>{student.guardianName}</td>{!compact && <td>{dateLabel(student.enrolledOn)}</td>}</tr>)}
  </tbody></table></div>;
}

function AttendancePage({ records, date, setDate, counts, canMark, onChange, onSave }: { records: AttendanceRecord[]; date: string; setDate: (date: string) => void; counts: { present: number; absent: number; late: number }; canMark: boolean; onChange: (studentId: number, status: AttendanceRecord["status"]) => void; onSave: () => void }) {
  return <section className="panel list-panel">
    <div className="list-toolbar attendance-toolbar"><div><h2>Daily attendance register</h2><p>Mark attendance by student for the selected date.</p></div><div className="toolbar-actions"><label className="date-field"><span>DATE</span><input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>{canMark && <button className="button button-primary" onClick={onSave}>Save attendance</button>}</div></div>
    <div className="attendance-summary"><div><i className="legend-dot green-dot" /><span>Present</span><strong>{counts.present}</strong></div><div><i className="legend-dot red-dot" /><span>Absent</span><strong>{counts.absent}</strong></div><div><i className="legend-dot amber-dot" /><span>Late</span><strong>{counts.late}</strong></div><span className="attendance-total">{records.length} students</span></div>
    <div className="table-wrap"><table className="register-table"><thead><tr><th>STUDENT</th><th>ADMISSION NO.</th><th>CLASS</th><th>STATUS</th></tr></thead><tbody>
      {records.map((record) => <tr key={record.studentId}><td><div className="student-cell"><div className="student-avatar">{record.firstName[0]}{record.lastName[0]}</div><div><strong>{record.firstName} {record.lastName}</strong></div></div></td><td><span className="admission-pill">{record.admissionNo}</span></td><td>{record.className}</td><td>{canMark ? <div className="status-picker">{(["present", "absent", "late"] as const).map((status) => <button key={status} className={`status-option ${record.status === status ? `selected ${status}` : ""}`} onClick={() => onChange(record.studentId, status)}>{status[0].toUpperCase()}{status.slice(1)}</button>)}</div> : <span className={`status-badge ${record.status || "unmarked"}`}>{record.status || "Not marked"}</span>}</td></tr>)}
    </tbody></table></div>
    {!records.length && <div className="empty-state"><div className="empty-icon">◷</div><strong>No students enrolled</strong><span>Student records will appear here once they are added.</span></div>}
    <p className="register-footnote">Changes are saved only when you select <strong>Save attendance</strong>. Unmarked students are left unchanged.</p>
  </section>;
}

function FeesPage({ invoices, canManage, onInvoice, onPay }: { invoices: Invoice[]; canManage: boolean; onInvoice: () => void; onPay: (id: number) => void }) {
  const totalOutstanding = invoices.reduce((sum, invoice) => sum + Math.max(invoice.amountCents - invoice.paidCents, 0), 0);
  return <>
    <div className="fee-summary-row"><StatCard label="Outstanding balance" value={money(totalOutstanding)} detail="Remaining across all invoices" icon="◉" tone="amber" /><StatCard label="Invoices recorded" value={String(invoices.length)} detail="Current fee ledger" icon="▤" tone="blue" /><StatCard label="Fully paid" value={String(invoices.filter((invoice) => invoice.paidCents >= invoice.amountCents).length)} detail="Invoices settled" icon="✓" tone="green" /></div>
    <section className="panel list-panel">
      <div className="list-toolbar"><div><h2>Fee invoices</h2><p>Partial payments update the remaining balance.</p></div>{canManage && <button className="button button-primary" onClick={onInvoice}>＋ New invoice</button>}</div>
      <div className="table-wrap"><table><thead><tr><th>STUDENT</th><th>DESCRIPTION</th><th>DUE DATE</th><th>AMOUNT</th><th>BALANCE</th><th>STATUS</th>{canManage && <th></th>}</tr></thead><tbody>
        {invoices.map((invoice) => {
          const balance = Math.max(invoice.amountCents - invoice.paidCents, 0);
          const status = balance === 0 ? "Paid" : invoice.paidCents > 0 ? "Partial" : "Unpaid";
          return <tr key={invoice.id}><td><div><strong>{invoice.firstName} {invoice.lastName}</strong><small className="class-sub">{invoice.admissionNo}</small></div></td><td>{invoice.description}</td><td>{dateLabel(invoice.dueDate)}</td><td>{money(invoice.amountCents)}</td><td><strong>{money(balance)}</strong></td><td><span className={`invoice-status ${status.toLowerCase()}`}>{status}</span></td>{canManage && <td>{balance > 0 && <button className="small-action" onClick={() => onPay(invoice.id)}>Record payment</button>}</td>}</tr>;
        })}
      </tbody></table></div>
      {!invoices.length && <div className="empty-state"><div className="empty-icon">◉</div><strong>No invoices yet</strong><span>Create an invoice to start tracking fees and payments.</span>{canManage && <button className="button button-primary" onClick={onInvoice}>＋ New invoice</button>}</div>}
    </section>
  </>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="form-field"><span>{label}</span>{children}</label>;
}

function Modal({ title, subtitle, onClose, children }: { title: string; subtitle: string; onClose: () => void; children: ReactNode }) {
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><div><h2 id="modal-title">{title}</h2><p>{subtitle}</p></div><button className="modal-close" onClick={onClose} aria-label="Close dialog">×</button></div>{children}</section></div>;
}

export default App;
