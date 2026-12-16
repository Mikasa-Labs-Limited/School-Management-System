import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import mikasaLogoDark from "./assets/mikasa-labs-dark.png";
import mikasaLogoLight from "./assets/mikasa-labs-light.png";
import { SCHOOL_MODULES, type SchoolModule } from "../shared/modules";

type Role = "admin" | "principal" | "teacher" | "finance" | "parent";
type User = { id: number; email: string; name: string; role: Role };
type StudentOption = { id: number; admissionNo: string; firstName: string; lastName: string; grade: string; className: string };
type StaffUser = { id: number; email: string; fullName: string; role: Role; createdAt: string };
type SchoolRecord = {
  id: string;
  moduleKey: string;
  title: string;
  status: "open" | "in_progress" | "completed";
  studentId: number | null;
  details: Record<string, string | number | boolean>;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  admissionNo?: string;
  studentFirstName?: string;
  studentLastName?: string;
};
type ParentOverview = {
  children: Student[];
  invoices: (Invoice & { studentId: number })[];
  attendance: { studentId: number; firstName: string; lastName: string; date: string; status: string }[];
  results: { id: string; studentId: number; firstName: string; lastName: string; title: string; details: Record<string, string | number | boolean>; createdAt: string }[];
  announcements: { id: string; title: string; details: Record<string, string | number | boolean>; createdAt: string }[];
  credits: { studentId: number; amountCents: number }[];
  receipts: { transactionId: string; receiptNo: string; studentId: number; amountCents: number; appliedCents: number; receivedAt: string }[];
  appointments: { id: string; studentId: number; title: string; details: Record<string, string | number | boolean>; createdAt: string }[];
};
type Student = {
  id: number;
  admissionNo: string;
  firstName: string;
  lastName: string;
  grade: string;
  className: string;
  guardianName: string;
  guardianPhone: string;
  guardianEmail: string;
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
type StudentCredit = { studentId: number; admissionNo: string; firstName: string; lastName: string; amountCents: number };
type AttendanceRecord = {
  studentId: number;
  admissionNo: string;
  firstName: string;
  lastName: string;
  className: string;
  status: "present" | "absent" | "late" | null;
};
type QueuedAttendance = {
  date: string;
  records: { studentId: number; status: "present" | "absent" | "late" }[];
};
type AuditLog = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  details: Record<string, string | number>;
  ipAddress: string;
  userAgent: string;
  createdAt: string;
  actorName: string | null;
};
type ReportType = "students" | "fees" | "attendance" | "assessments" | "staff" | "inventory" | "nemis";
type NotificationRecord = {
  id: string;
  recipient: string;
  channel: "sms" | "email";
  message: string;
  status: "pending" | "sending" | "sent" | "failed";
  failureReason: string;
  createdAt: string;
  sentAt: string | null;
  admissionNo: string;
  firstName: string;
  lastName: string;
};
type Summary = { students: number; presentToday: number; absentToday: number; outstandingCents: number; averageAssessmentScore: number; assessmentCount: number };
type Page = "Overview" | "Students" | "Attendance" | "Fees & billing" | "Modules" | "Parent portal" | "User access" | "Notifications" | "Audit log";
const navIcons: Record<Page, string> = {
  Overview: "⌂",
  Students: "▤",
  Attendance: "◷",
  "Fees & billing": "◉",
  Modules: "▦",
  "Parent portal": "♧",
  "User access": "♙",
  Notifications: "✉",
  "Audit log": "≋",
};

const currency = import.meta.env.VITE_CURRENCY || "KES";
const localDate = new Date();
const today = `${localDate.getFullYear()}-${String(localDate.getMonth() + 1).padStart(2, "0")}-${String(localDate.getDate()).padStart(2, "0")}`;
const emptySummary: Summary = { students: 0, presentToday: 0, absentToday: 0, outstandingCents: 0, averageAssessmentScore: 0, assessmentCount: 0 };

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

function readAttendanceQueue(): QueuedAttendance[] {
  const saved = localStorage.getItem("mikasa-attendance-queue");
  if (!saved) return [];
  let queue: unknown;
  try {
    queue = JSON.parse(saved);
  } catch {
    throw new Error("The offline attendance queue is corrupted. Contact an administrator before clearing browser storage.");
  }
  if (!Array.isArray(queue) || queue.some((entry) =>
    typeof entry?.date !== "string" || !Array.isArray(entry.records)
    || entry.records.some((record: unknown) =>
      typeof record !== "object" || record === null
      || !("studentId" in record) || !Number.isInteger(record.studentId)
      || !("status" in record) || !["present", "absent", "late"].includes(String(record.status)),
    ),
  )) {
    throw new Error("The offline attendance queue has an invalid format. Contact an administrator before clearing browser storage.");
  }
  return queue as QueuedAttendance[];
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
  const [page, setPage] = useState<Page>(() => user?.role === "parent" ? "Parent portal" : "Overview");
  const [students, setStudents] = useState<Student[]>([]);
  const [studentOptions, setStudentOptions] = useState<StudentOption[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [studentCredits, setStudentCredits] = useState<StudentCredit[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [records, setRecords] = useState<SchoolRecord[]>([]);
  const [users, setUsers] = useState<StaffUser[]>([]);
  const [parentOverview, setParentOverview] = useState<ParentOverview | null>(null);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [selectedModuleKey, setSelectedModuleKey] = useState("admissions");
  const [editingRecord, setEditingRecord] = useState<SchoolRecord | null>(null);
  const [enrollmentRecord, setEnrollmentRecord] = useState<SchoolRecord | null>(null);
  const [recordModalOpen, setRecordModalOpen] = useState(false);
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [rolloverOpen, setRolloverOpen] = useState(false);
  const [appointmentModalOpen, setAppointmentModalOpen] = useState(false);
  const syncingAttendance = useRef(false);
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

  const loadStudentOptions = useCallback(async () => {
    const data = await api<{ students: StudentOption[] }>("/student-options", token);
    setStudentOptions(data.students);
  }, [token]);

  const loadInvoices = useCallback(async () => {
    const data = await api<{ invoices: Invoice[]; studentCredits: StudentCredit[] }>("/invoices", token);
    setInvoices(data.invoices);
    setStudentCredits(data.studentCredits);
  }, [token]);

  const loadAuditLogs = useCallback(async () => {
    const data = await api<{ auditLogs: AuditLog[] }>("/audit-logs", token);
    setAuditLogs(data.auditLogs);
  }, [token]);

  const loadRecords = useCallback(async () => {
    const data = await api<{ records: SchoolRecord[] }>(`/records?module=${encodeURIComponent(selectedModuleKey)}`, token);
    setRecords(data.records);
  }, [selectedModuleKey, token]);

  const loadUsers = useCallback(async () => {
    const data = await api<{ users: StaffUser[] }>("/users", token);
    setUsers(data.users);
  }, [token]);

  const loadParentOverview = useCallback(async () => {
    const data = await api<ParentOverview>("/parent/overview", token);
    setParentOverview(data);
  }, [token]);

  const loadNotifications = useCallback(async () => {
    const data = await api<{ notifications: NotificationRecord[] }>("/notifications", token);
    setNotifications(data.notifications);
  }, [token]);

  const loadAttendance = useCallback(async () => {
    try {
      const data = await api<{ attendance: AttendanceRecord[] }>(`/attendance?date=${attendanceDate}`, token);
      setAttendance(data.attendance);
      sessionStorage.setItem(`mikasa-attendance-roster-${attendanceDate}`, JSON.stringify(data.attendance));
    } catch (reason) {
      if (!navigator.onLine) {
        const cached = sessionStorage.getItem(`mikasa-attendance-roster-${attendanceDate}`);
        if (cached) {
          try {
            setAttendance(JSON.parse(cached) as AttendanceRecord[]);
            return;
          } catch {
            throw new Error("The offline attendance register is corrupted. Reconnect and refresh to restore it.");
          }
        }
      }
      throw reason;
    }
  }, [attendanceDate, token]);

  const syncQueuedAttendance = useCallback(async () => {
    if (!token || !navigator.onLine || syncingAttendance.current) return;
    syncingAttendance.current = true;
    try {
      let queue = readAttendanceQueue();
      let synced = 0;
      while (queue.length) {
        const entry = queue[0];
        await api("/attendance", token, { method: "PUT", body: JSON.stringify(entry) });
        queue = queue.slice(1);
        localStorage.setItem("mikasa-attendance-queue", JSON.stringify(queue));
        synced += 1;
      }
      if (synced) {
        await Promise.all([loadAttendance(), loadSummary()]);
        setNotice(`${synced} offline attendance update${synced === 1 ? "" : "s"} synced.`);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Offline attendance could not be synchronized.");
    } finally {
      syncingAttendance.current = false;
    }
  }, [loadAttendance, loadSummary, token]);

  const refresh = useCallback(async () => {
    setError("");
    setLoading(true);
    try {
      const tasks: Promise<void>[] = [];
      if (user?.role !== "parent") tasks.push(loadSummary());
      if (user?.role !== "finance" && user?.role !== "parent") tasks.push(loadStudents());
      if (user?.role !== "parent") tasks.push(loadStudentOptions());
      await Promise.all(tasks);
      if (user?.role === "admin" || user?.role === "principal" || user?.role === "finance") await loadInvoices();
      if ((page === "Attendance" || page === "Overview") && ["admin", "principal", "teacher"].includes(user?.role || "")) await loadAttendance();
      if (page === "Audit log" && user?.role === "admin") await loadAuditLogs();
      if (page === "Modules") await loadRecords();
      if (page === "User access" && user?.role === "admin") await loadUsers();
      if (page === "Parent portal" && user?.role === "parent") await loadParentOverview();
      if (page === "Notifications" && (user?.role === "admin" || user?.role === "principal")) await loadNotifications();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Could not load school data.";
      setError(message);
      if (message.includes("Session is invalid") || message.includes("Authentication required") || message.includes("permissions changed")) signOut();
    } finally {
      setLoading(false);
    }
  }, [loadAttendance, loadAuditLogs, loadInvoices, loadNotifications, loadParentOverview, loadRecords, loadStudents, loadStudentOptions, loadSummary, loadUsers, page, user?.role]);

  useEffect(() => {
    if (token) void refresh();
  }, [token, refresh]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!token) return;
    const handleOnline = () => void syncQueuedAttendance();
    window.addEventListener("online", handleOnline);
    if (navigator.onLine) handleOnline();
    return () => window.removeEventListener("online", handleOnline);
  }, [syncQueuedAttendance, token]);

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
    setPage(nextUser.role === "parent" ? "Parent portal" : "Overview");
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
      .filter((record): record is AttendanceRecord & { status: "present" | "absent" | "late" } => record.status !== null)
      .map(({ studentId, status }) => ({ studentId, status }));
    if (!records.length) {
      setError("Mark at least one student before saving attendance.");
      return;
    }
    if (!navigator.onLine) {
      try {
        const queue = readAttendanceQueue();
        const existing = queue.find((entry) => entry.date === attendanceDate);
        const merged = new Map((existing?.records || []).map((record) => [record.studentId, record]));
        records.forEach((record) => merged.set(record.studentId, record));
        const nextEntry: QueuedAttendance = { date: attendanceDate, records: [...merged.values()] };
        const nextQueue = [...queue.filter((entry) => entry.date !== attendanceDate), nextEntry];
        localStorage.setItem("mikasa-attendance-queue", JSON.stringify(nextQueue));
        sessionStorage.setItem(`mikasa-attendance-roster-${attendanceDate}`, JSON.stringify(attendance));
        setNotice("Attendance saved on this device and will sync when internet returns.");
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Offline attendance could not be saved.");
      }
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

  async function submitModuleRecord(event: FormEvent<HTMLFormElement>, module: SchoolModule) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const fields: Record<string, string | number | boolean> = {};
    for (const field of module.fields) {
      const value = String(form.get(field.key) || "");
      fields[field.key] = field.type === "number" && value ? Number(value) : value;
    }
    const rawStudentId = fields.studentId;
    const payload = {
      moduleKey: module.key,
      title: String(form.get("recordTitle") || ""),
      status: String(form.get("recordStatus") || "open"),
      studentId: rawStudentId ? Number(rawStudentId) : null,
      fields,
    };
    try {
      await api(editingRecord ? `/records/${editingRecord.id}` : "/records", token, {
        method: editingRecord ? "PUT" : "POST",
        body: JSON.stringify(payload),
      });
      setRecordModalOpen(false);
      setEditingRecord(null);
      setNotice(editingRecord ? "Record updated." : "Record added.");
      await loadRecords();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Record could not be saved.");
    }
  }

  async function archiveModuleRecord(record: SchoolRecord) {
    if (!window.confirm(`Archive "${record.title}"? It will no longer appear in this register.`)) return;
    try {
      await api(`/records/${record.id}`, token, { method: "DELETE" });
      setNotice("Record archived.");
      await loadRecords();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Record could not be archived.");
    }
  }

  async function submitEnrollment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!enrollmentRecord) return;
    const form = new FormData(event.currentTarget);
    const payload = Object.fromEntries(form.entries());
    try {
      await api(`/admissions/${enrollmentRecord.id}/enroll`, token, { method: "POST", body: JSON.stringify(payload) });
      setEnrollmentRecord(null);
      setNotice("Applicant enrolled and added to the student register.");
      await Promise.all([loadRecords(), loadStudents(), loadStudentOptions(), loadSummary()]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Applicant could not be enrolled.");
    }
  }

  async function submitRollover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = {
      academicYear: String(form.get("academicYear") || ""),
      grade: String(form.get("grade") || ""),
      className: String(form.get("className") || ""),
      studentIds: form.getAll("studentIds").map(Number),
    };
    try {
      const result = await api<{ promoted: number; academicYear: string }>("/rollover", token, { method: "POST", body: JSON.stringify(payload) });
      setRolloverOpen(false);
      setNotice(`${result.promoted} student${result.promoted === 1 ? "" : "s"} promoted for ${result.academicYear}. Fee balances and credits remain on the student accounts.`);
      await Promise.all([loadRecords(), loadStudents(), loadStudentOptions()]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The academic rollover could not be completed.");
    }
  }

  async function submitParentAppointment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = {
      studentId: Number(form.get("studentId")),
      contactName: String(form.get("contactName") || ""),
      date: String(form.get("date") || ""),
      time: String(form.get("time") || ""),
      message: String(form.get("message") || ""),
    };
    try {
      await api("/parent/appointments", token, { method: "POST", body: JSON.stringify(payload) });
      setAppointmentModalOpen(false);
      setNotice("Appointment request sent to the school.");
      await loadParentOverview();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Appointment request could not be sent.");
    }
  }

  async function submitUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const role = String(form.get("role") || "");
    const payload = {
      email: String(form.get("email") || ""),
      fullName: String(form.get("fullName") || ""),
      password: String(form.get("password") || ""),
      role,
      studentIds: form.getAll("studentIds").map(Number),
    };
    try {
      await api("/users", token, { method: "POST", body: JSON.stringify(payload) });
      setUserModalOpen(false);
      setNotice("User account created.");
      await loadUsers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "User account could not be created.");
    }
  }

  async function changeUserRole(id: number, role: Role) {
    try {
      await api(`/users/${id}/role`, token, { method: "PATCH", body: JSON.stringify({ role }) });
      setNotice("User role updated.");
      await loadUsers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "User role could not be changed.");
    }
  }

  async function dispatchNotifications() {
    try {
      const result = await api<{ sent: number; failed: number; pending: number; configured: boolean }>("/notifications/dispatch", token, { method: "POST", body: JSON.stringify({ retryFailed: true }) });
      setNotice(result.configured ? `SMS queue processed: ${result.sent} sent, ${result.failed} failed, ${result.pending} pending.` : `${result.pending} SMS messages queued. Configure the SMS gateway to deliver them.`);
      await loadNotifications();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The notification queue could not be processed.");
    }
  }

  async function exportReport(reportType: ReportType, from: string, to: string) {
    const query = new URLSearchParams({ type: reportType });
    if (from) query.set("from", from);
    if (to) query.set("to", to);
    try {
      const response = await fetch(`/api/reports/export?${query}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "The report could not be exported.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${reportType}-report.csv`;
      link.click();
      URL.revokeObjectURL(url);
      setNotice("Report downloaded.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The report could not be exported.");
    }
  }

  const nav: Page[] = user.role === "parent"
    ? ["Parent portal"]
    : user.role === "admin"
    ? ["Overview", "Students", "Attendance", "Fees & billing", "Modules", "User access", "Notifications", "Audit log"]
    : user.role === "finance"
    ? ["Overview", "Fees & billing", "Modules"]
    : user.role === "teacher"
      ? ["Overview", "Students", "Attendance", "Modules"]
      : ["Overview", "Students", "Attendance", "Fees & billing", "Modules", "Notifications"];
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
          {nav.map((item) => (
            <button key={item} className={`nav-item ${page === item ? "active" : ""}`} onClick={() => {
              if (item === "Modules") {
                setSelectedModuleKey(SCHOOL_MODULES.find((module) => module.readRoles.includes(user.role))?.key || "reports");
              }
              setPage(item);
              setError("");
            }}>
              <span className="nav-icon">{navIcons[item]}</span>{item}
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
          {page === "Fees & billing" && <FeesPage invoices={invoices} credits={studentCredits} canManage={canManageFees} onInvoice={() => setModal("invoice")} onPay={(id) => setPaymentInvoice(id)} />}
          {page === "Modules" && <ModuleWorkspace
            modules={SCHOOL_MODULES.filter((module) => module.readRoles.includes(user.role))}
            selectedKey={selectedModuleKey}
            onSelect={(key) => setSelectedModuleKey(key)}
            records={records}
            students={studentOptions}
            role={user.role}
            onAdd={() => { setEditingRecord(null); setRecordModalOpen(true); }}
            onEdit={(record) => { setEditingRecord(record); setRecordModalOpen(true); }}
            onArchive={(record) => void archiveModuleRecord(record)}
            onEnroll={(record) => setEnrollmentRecord(record)}
            onRollover={() => setRolloverOpen(true)}
            onExport={(type, from, to) => void exportReport(type, from, to)}
          />}
          {page === "User access" && user.role === "admin" && <UserAccessPage users={users} onAdd={() => setUserModalOpen(true)} onRoleChange={(id, role) => void changeUserRole(id, role)} currentUserId={user.id} />}
          {page === "Notifications" && (user.role === "admin" || user.role === "principal") && <NotificationQueuePage notifications={notifications} canDispatch={user.role === "admin"} onDispatch={() => void dispatchNotifications()} />}
          {page === "Parent portal" && user.role === "parent" && <ParentPortalPage data={parentOverview} onBookAppointment={() => setAppointmentModalOpen(true)} />}
          {page === "Audit log" && user.role === "admin" && <AuditLogPage logs={auditLogs} />}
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
          <Field label="Guardian email"><input name="guardianEmail" type="email" maxLength={254} placeholder="Optional" /></Field>
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Save student</button></div>
        </form>
      </Modal>}
      {modal === "invoice" && <Modal title="Create an invoice" subtitle="Add a fee invoice to a student's account." onClose={() => setModal(null)}>
        <form className="form-grid" onSubmit={(event) => void submitInvoice(event)}>
          <Field label="Student"><select name="studentId" required defaultValue=""><option value="" disabled>Select a student</option>{studentOptions.map((student) => <option key={student.id} value={student.id}>{student.admissionNo} · {student.firstName} {student.lastName}</option>)}</select></Field>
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
      {recordModalOpen && page === "Modules" && (() => {
        const module = SCHOOL_MODULES.find((item) => item.key === selectedModuleKey);
        return module ? <ModuleRecordModal module={module} record={editingRecord} students={studentOptions} onClose={() => { setRecordModalOpen(false); setEditingRecord(null); }} onSubmit={(event) => void submitModuleRecord(event, module)} /> : null;
      })()}
      {userModalOpen && <Modal title="Create user account" subtitle="Create a staff login or parent account with linked student access." onClose={() => setUserModalOpen(false)}>
        <form className="form-grid" onSubmit={(event) => void submitUser(event)}>
          <Field label="Full name"><input name="fullName" required maxLength={120} /></Field>
          <Field label="Email"><input name="email" type="email" required maxLength={254} /></Field>
          <Field label="Temporary password (12+ characters)"><input name="password" type="password" required minLength={12} maxLength={200} autoComplete="new-password" /></Field>
          <Field label="Role"><select name="role" required defaultValue="teacher"><option value="admin">Administrator</option><option value="principal">Principal</option><option value="teacher">Teacher</option><option value="finance">Finance</option><option value="parent">Parent / guardian</option></select></Field>
          <fieldset className="student-link-field"><legend>Link students for parent accounts</legend>{studentOptions.map((student) => <label key={student.id}><input type="checkbox" name="studentIds" value={student.id} />{student.admissionNo} · {student.firstName} {student.lastName}</label>)}</fieldset>
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setUserModalOpen(false)}>Cancel</button><button className="button button-primary">Create account</button></div>
        </form>
      </Modal>}
      {enrollmentRecord && <Modal title="Enroll applicant" subtitle="Confirm the admission number, class placement, and guardian contacts." onClose={() => setEnrollmentRecord(null)}>
        <form className="form-grid" onSubmit={(event) => void submitEnrollment(event)}>
          <Field label="Admission number"><input name="admissionNo" required maxLength={30} defaultValue={String(enrollmentRecord.details.admissionNo || "")} /></Field>
          <div className="field-pair"><Field label="First name"><input name="firstName" required maxLength={80} defaultValue={String(enrollmentRecord.details.studentFirstName || "")} /></Field><Field label="Last name"><input name="lastName" required maxLength={80} defaultValue={String(enrollmentRecord.details.studentLastName || "")} /></Field></div>
          <div className="field-pair"><Field label="Grade / level"><input name="grade" required maxLength={40} defaultValue={String(enrollmentRecord.details.grade || "")} /></Field><Field label="Class / stream"><input name="className" required maxLength={40} defaultValue={String(enrollmentRecord.details.className || "")} /></Field></div>
          <Field label="Parent / guardian name"><input name="guardianName" required maxLength={120} defaultValue={String(enrollmentRecord.details.guardianName || "")} /></Field>
          <div className="field-pair"><Field label="Guardian phone"><input name="guardianPhone" type="tel" maxLength={30} defaultValue={String(enrollmentRecord.details.guardianPhone || "")} /></Field><Field label="Guardian email"><input name="guardianEmail" type="email" maxLength={254} defaultValue={String(enrollmentRecord.details.guardianEmail || "")} /></Field></div>
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setEnrollmentRecord(null)}>Cancel</button><button className="button button-primary">Enroll student</button></div>
        </form>
      </Modal>}
      {rolloverOpen && <RolloverModal students={studentOptions} onClose={() => setRolloverOpen(false)} onSubmit={(event) => void submitRollover(event)} />}
      {appointmentModalOpen && parentOverview && <Modal title="Book a parent-teacher appointment" subtitle="Request a meeting for one of your linked students." onClose={() => setAppointmentModalOpen(false)}>
        <form className="form-grid" onSubmit={(event) => void submitParentAppointment(event)}>
          <Field label="Student"><select name="studentId" required defaultValue=""><option value="" disabled>Select a child</option>{parentOverview.children.map((child) => <option key={child.id} value={child.id}>{child.firstName} {child.lastName} · {child.className}</option>)}</select></Field>
          <Field label="Teacher / contact requested"><input name="contactName" required maxLength={120} /></Field>
          <div className="field-pair"><Field label="Date"><input name="date" type="date" required min={today} /></Field><Field label="Time"><input name="time" type="time" required /></Field></div>
          <Field label="Reason / notes"><textarea name="message" rows={3} maxLength={1000} /></Field>
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setAppointmentModalOpen(false)}>Cancel</button><button className="button button-primary">Send request</button></div>
        </form>
      </Modal>}
    </div>
  );
}

function pageDescription(page: Page) {
  if (page === "Students") return "Manage admissions, class placement, and guardian contacts.";
  if (page === "Attendance") return "Record and review daily student attendance.";
  if (page === "Fees & billing") return "Track invoices, partial payments, and outstanding balances.";
  if (page === "Modules") return "Run the academic, finance, student-life, and community workflows for your school.";
  if (page === "Parent portal") return "Your children’s attendance, results, balances, and school notices.";
  if (page === "User access") return "Provision staff and parent accounts and manage access roles.";
  if (page === "Notifications") return "Review automated parent messages and retry queued SMS delivery.";
  if (page === "Audit log") return "Review an append-only history of important school record changes.";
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
      <StatCard label="CBC assessment average" value={summary.assessmentCount ? `${Math.round(summary.averageAssessmentScore)}%` : "—"} detail={`${summary.assessmentCount} scored assessments`} icon="◎" tone="blue" />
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
    {students.map((student) => <tr key={student.id}><td><div className="student-cell"><div className="student-avatar">{student.firstName[0]}{student.lastName[0]}</div><div><strong>{student.firstName} {student.lastName}</strong><small>{student.guardianPhone || student.guardianEmail || "No guardian contact recorded"}</small></div></div></td><td><span className="admission-pill">{student.admissionNo}</span></td><td><strong className="class-name">{student.grade}</strong><small className="class-sub">{student.className}</small></td><td>{student.guardianName}</td>{!compact && <td>{dateLabel(student.enrolledOn)}</td>}</tr>)}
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

function FeesPage({ invoices, credits, canManage, onInvoice, onPay }: { invoices: Invoice[]; credits: StudentCredit[]; canManage: boolean; onInvoice: () => void; onPay: (id: number) => void }) {
  const totalOutstanding = invoices.reduce((sum, invoice) => sum + Math.max(invoice.amountCents - invoice.paidCents, 0), 0);
  const totalCredits = credits.reduce((sum, credit) => sum + credit.amountCents, 0);
  return <>
    <div className="fee-summary-row"><StatCard label="Net outstanding" value={money(Math.max(totalOutstanding - totalCredits, 0))} detail="After student account credits" icon="◉" tone="amber" /><StatCard label="Invoices recorded" value={String(invoices.length)} detail="Current fee ledger" icon="▤" tone="blue" /><StatCard label="Account credits" value={money(totalCredits)} detail={`${credits.length} student account${credits.length === 1 ? "" : "s"} with credit`} icon="＋" tone="purple" /><StatCard label="Fully paid" value={String(invoices.filter((invoice) => invoice.paidCents >= invoice.amountCents).length)} detail="Invoices settled" icon="✓" tone="green" /></div>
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
    {!!credits.length && <section className="panel list-panel credit-panel"><div className="list-toolbar"><div><h2>Unapplied student credits</h2><p>Overpayments are retained against the student account until allocated.</p></div></div><div className="table-wrap"><table><thead><tr><th>STUDENT</th><th>ADMISSION NO.</th><th>CREDIT BALANCE</th></tr></thead><tbody>{credits.map((credit) => <tr key={credit.studentId}><td>{credit.firstName} {credit.lastName}</td><td>{credit.admissionNo}</td><td><strong>{money(credit.amountCents)}</strong></td></tr>)}</tbody></table></div></section>}
  </>;
}

function AuditLogPage({ logs }: { logs: AuditLog[] }) {
  return <section className="panel list-panel">
    <div className="list-toolbar">
      <div><h2>Activity history</h2><p>Latest 200 changes to student, attendance, and fee records.</p></div>
      <span className="audit-immutable">Append-only log</span>
    </div>
    <div className="table-wrap"><table><thead><tr><th>ACTIVITY</th><th>RECORD</th><th>PERFORMED BY</th><th>DATE &amp; TIME</th><th>IP ADDRESS</th><th>DEVICE / BROWSER</th><th>DETAILS</th></tr></thead><tbody>
      {logs.map((log) => <tr key={log.id}>
        <td><strong>{log.action.replaceAll(".", " ")}</strong></td>
        <td>{log.entityType} · {log.entityId}</td>
        <td>{log.actorName || "Former user"}</td>
        <td>{new Date(log.createdAt).toLocaleString()}</td>
        <td>{log.ipAddress || "—"}</td>
        <td>{log.userAgent || "—"}</td>
        <td>{Object.entries(log.details).map(([key, value]) => `${key}: ${value}`).join(", ") || "—"}</td>
      </tr>)}
    </tbody></table></div>
    {!logs.length && <div className="empty-state"><div className="empty-icon">≋</div><strong>No activity recorded yet</strong><span>Changes made from now on will appear here.</span></div>}
  </section>;
}

function ModuleWorkspace({
  modules, selectedKey, onSelect, records, students, role, onAdd, onEdit, onArchive, onEnroll, onRollover, onExport,
}: {
  modules: SchoolModule[];
  selectedKey: string;
  onSelect: (key: string) => void;
  records: SchoolRecord[];
  students: StudentOption[];
  role: Role;
  onAdd: () => void;
  onEdit: (record: SchoolRecord) => void;
  onArchive: (record: SchoolRecord) => void;
  onEnroll: (record: SchoolRecord) => void;
  onRollover: () => void;
  onExport: (type: ReportType, from: string, to: string) => void;
}) {
  const selected = modules.find((module) => module.key === selectedKey) || modules[0];
  if (!selected) return <div className="empty-state"><strong>No modules are available for this account.</strong></div>;
  const groups = [...new Set(modules.map((module) => module.group))];
  const canWrite = selected.writeRoles.includes(role);
  return <>
    <div className="module-directory">
      {groups.map((group) => <section className="module-group" key={group}>
        <div className="module-group-heading"><p className="eyebrow">{group.toUpperCase()}</p></div>
        <div className="module-card-grid">
          {modules.filter((module) => module.group === group).map((module) => <button key={module.key} className={`module-card ${module.key === selected.key ? "selected" : ""}`} onClick={() => onSelect(module.key)}>
            <strong>{module.name}</strong><span>{module.description}</span><b>Open workspace →</b>
          </button>)}
        </div>
      </section>)}
    </div>
    {selected.key === "reports" && <ReportsPage role={role} onExport={onExport} />}
    <section className="panel list-panel module-record-panel">
      <div className="list-toolbar">
        <div><h2>{selected.name}</h2><p>{selected.description}</p></div>
        {canWrite && <div className="toolbar-actions">{selected.key === "clearance" && <button className="button button-secondary" onClick={onRollover}>Batch promote students</button>}<button className="button button-primary" onClick={onAdd}>＋ Add record</button></div>}
      </div>
      <div className="table-wrap"><table><thead><tr><th>RECORD</th><th>STUDENT</th><th>STATUS</th><th>UPDATED</th><th>DETAILS</th>{canWrite && <th>ACTIONS</th>}</tr></thead><tbody>
        {records.map((record) => {
          const linkedStudent = students.find((studentItem) => studentItem.id === record.studentId);
          const detailText = Object.entries(record.details)
            .filter(([key, value]) => key !== "studentId" && value !== "")
            .map(([key, value]) => `${key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)}: ${String(value)}`)
            .join(" · ");
          return <tr key={record.id}>
            <td><strong>{record.title}</strong><small>By {record.createdBy || "School staff"}</small></td>
            <td>{linkedStudent ? `${linkedStudent.firstName} ${linkedStudent.lastName} · ${linkedStudent.admissionNo}` : record.admissionNo || "—"}</td>
            <td><span className={`status-badge ${record.status}`}>{record.status.replace("_", " ")}</span></td>
            <td>{new Date(record.updatedAt).toLocaleDateString()}</td>
            <td className="record-details">{detailText || "—"}</td>
            {canWrite && <td><div className="record-actions">{selected.key === "admissions" && record.details.stage === "Offer made" && <button className="small-action" onClick={() => onEnroll(record)}>Enroll</button>}<button className="small-action" onClick={() => onEdit(record)}>Edit</button><button className="small-action danger-action" onClick={() => onArchive(record)}>Archive</button></div></td>}
          </tr>;
        })}
      </tbody></table></div>
      {!records.length && <div className="empty-state"><div className="empty-icon">▦</div><strong>No {selected.name.toLowerCase()} records yet</strong><span>Add a record to start managing this workflow.</span>{canWrite && <button className="button button-primary" onClick={onAdd}>＋ Add record</button>}</div>}
    </section>
  </>;
}

function ReportsPage({ role, onExport }: { role: Role; onExport: (type: ReportType, from: string, to: string) => void }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const exports: { type: ReportType; label: string; description: string; roles: Role[] }[] = [
    { type: "students", label: "Student register", description: "Enrollment, class placement, and guardian contacts.", roles: ["admin", "principal", "teacher"] },
    { type: "fees", label: "Fees & balances", description: "Invoices, payments, and outstanding balances.", roles: ["admin", "principal", "finance"] },
    { type: "attendance", label: "Attendance", description: "Daily attendance records for a selected period.", roles: ["admin", "principal", "teacher"] },
    { type: "assessments", label: "Exams & CBC", description: "Marks, CBC levels, and teacher feedback.", roles: ["admin", "principal", "teacher"] },
    { type: "staff", label: "Staff directory", description: "Staff roles, subjects, and assigned classes.", roles: ["admin", "principal"] },
    { type: "inventory", label: "Stores & assets", description: "Procurement, library, and facilities records.", roles: ["admin", "principal", "finance"] },
    { type: "nemis", label: "NEMIS / KEMIS extract", description: "Student and guardian data in CSV format.", roles: ["admin", "principal"] },
  ];
  return <section className="panel report-export-panel">
    <div className="panel-heading"><div><p className="eyebrow">DOWNLOADABLE EXPORTS</p><h2>Generate a school report</h2></div></div>
    <div className="report-date-range"><label className="date-field"><span>FROM</span><input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label><label className="date-field"><span>TO</span><input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label><span>Leave dates blank for all available records.</span></div>
    <div className="report-export-grid">{exports.filter((item) => item.roles.includes(role)).map((item) => <article key={item.type}><div><strong>{item.label}</strong><span>{item.description}</span></div><button className="button button-secondary" onClick={() => onExport(item.type, from, to)}>Download CSV</button></article>)}</div>
  </section>;
}

function ModuleRecordModal({ module, record, students, onClose, onSubmit }: {
  module: SchoolModule;
  record: SchoolRecord | null;
  students: StudentOption[];
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return <Modal title={record ? `Edit ${module.name.toLowerCase()} record` : `Add to ${module.name.toLowerCase()}`} subtitle={module.description} onClose={onClose}>
    <form key={record?.id || module.key} className="form-grid module-form" onSubmit={onSubmit}>
      <Field label="Record title"><input name="recordTitle" required maxLength={160} defaultValue={record?.title || ""} /></Field>
      <div className="field-pair">
        <Field label="Workflow status"><select name="recordStatus" defaultValue={record?.status || "open"}><option value="open">Open</option><option value="in_progress">In progress</option><option value="completed">Completed</option></select></Field>
        <span className="record-status-help">Use status to track the overall workflow, separately from module-specific fields.</span>
      </div>
      {module.fields.map((field) => {
        const value = record?.details[field.key];
        const common = { name: field.key, required: field.required, defaultValue: value === undefined ? "" : String(value) };
        if (field.type === "student") return <Field key={field.key} label={field.label}><select {...common}><option value="">Select a student</option>{students.map((studentItem) => <option key={studentItem.id} value={studentItem.id}>{studentItem.admissionNo} · {studentItem.firstName} {studentItem.lastName}</option>)}</select></Field>;
        if (field.type === "select") return <Field key={field.key} label={field.label}><select {...common}><option value="">Select…</option>{field.options?.map((option) => <option key={option} value={option}>{option}</option>)}</select></Field>;
        if (field.type === "textarea") return <Field key={field.key} label={field.label}><textarea {...common} rows={3} maxLength={2000} /></Field>;
        return <Field key={field.key} label={field.label}><input {...common} type={field.type} maxLength={field.type === "number" ? undefined : 2000} step={field.type === "number" ? "any" : undefined} /></Field>;
      })}
      <div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cancel</button><button className="button button-primary">{record ? "Save changes" : "Create record"}</button></div>
    </form>
  </Modal>;
}

function RolloverModal({ students, onClose, onSubmit }: {
  students: StudentOption[];
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return <Modal title="Academic year rollover" subtitle="Promote selected students together. Their fee invoices and credit balances remain attached to their student accounts." onClose={onClose}>
    <form className="form-grid" onSubmit={onSubmit}>
      <Field label="Academic year"><input name="academicYear" required placeholder="e.g. 2027" maxLength={40} /></Field>
      <div className="field-pair"><Field label="Next grade"><input name="grade" required maxLength={40} placeholder="e.g. Grade 9" /></Field><Field label="Next class / stream"><input name="className" required maxLength={40} placeholder="e.g. 9 East" /></Field></div>
      <fieldset className="student-link-field rollover-student-list"><legend>Select students</legend>{students.map((studentItem) => <label key={studentItem.id}><input type="checkbox" name="studentIds" value={studentItem.id} />{studentItem.admissionNo} · {studentItem.firstName} {studentItem.lastName} <small>{studentItem.grade} / {studentItem.className}</small></label>)}</fieldset>
      <div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cancel</button><button className="button button-primary">Promote selected</button></div>
    </form>
  </Modal>;
}

function UserAccessPage({ users, onAdd, onRoleChange, currentUserId }: {
  users: StaffUser[];
  onAdd: () => void;
  onRoleChange: (id: number, role: Role) => void;
  currentUserId: number;
}) {
  return <section className="panel list-panel">
    <div className="list-toolbar"><div><h2>User accounts &amp; permissions</h2><p>Parent accounts are restricted to linked children’s information.</p></div><button className="button button-primary" onClick={onAdd}>＋ Create account</button></div>
    <div className="table-wrap"><table><thead><tr><th>USER</th><th>EMAIL</th><th>ROLE</th><th>CREATED</th></tr></thead><tbody>
      {users.map((account) => <tr key={account.id}><td><strong>{account.fullName}</strong>{account.id === currentUserId && <small>Your account</small>}</td><td>{account.email}</td><td><select aria-label={`Role for ${account.fullName}`} value={account.role} onChange={(event) => onRoleChange(account.id, event.target.value as Role)}><option value="admin">Administrator</option><option value="principal">Principal</option><option value="teacher">Teacher</option><option value="finance">Finance</option><option value="parent">Parent</option></select></td><td>{dateLabel(account.createdAt)}</td></tr>)}
    </tbody></table></div>
    {!users.length && <div className="empty-state"><strong>No accounts found</strong></div>}
  </section>;
}

function NotificationQueuePage({ notifications, canDispatch, onDispatch }: {
  notifications: NotificationRecord[];
  canDispatch: boolean;
  onDispatch: () => void;
}) {
  const pending = notifications.filter((notification) => notification.status === "pending").length;
  const failed = notifications.filter((notification) => notification.status === "failed").length;
  return <section className="panel list-panel">
    <div className="list-toolbar"><div><h2>Parent notification queue</h2><p>{pending} pending · {failed} failed · {notifications.length} recent message{notifications.length === 1 ? "" : "s"}</p></div>{canDispatch && <button className="button button-primary" onClick={onDispatch}>Process / retry SMS</button>}</div>
    <div className="table-wrap"><table><thead><tr><th>STUDENT</th><th>RECIPIENT</th><th>MESSAGE</th><th>STATUS</th><th>QUEUED</th><th>DELIVERY ERROR</th></tr></thead><tbody>
      {notifications.map((notification) => <tr key={notification.id}>
        <td>{notification.firstName} {notification.lastName}<small>{notification.admissionNo}</small></td>
        <td>{notification.recipient}</td>
        <td className="record-details">{notification.message}</td>
        <td><span className={`status-badge ${notification.status}`}>{notification.status}</span></td>
        <td>{new Date(notification.createdAt).toLocaleString()}</td>
        <td>{notification.failureReason || "—"}</td>
      </tr>)}
    </tbody></table></div>
    {!notifications.length && <div className="empty-state"><div className="empty-icon">✉</div><strong>No parent notifications yet</strong><span>Absence alerts and queued SMS will appear here.</span></div>}
  </section>;
}

function ParentPortalPage({ data, onBookAppointment }: { data: ParentOverview | null; onBookAppointment: () => void }) {
  if (!data) return <div className="loading-indicator">Loading your family’s school updates…</div>;
  return <>
    <div className="parent-child-grid">{data.children.map((child) => {
      const attendance = data.attendance.filter((entry) => entry.studentId === child.id);
      const present = attendance.filter((entry) => entry.status === "present").length;
      const childInvoices = data.invoices.filter((invoice) => invoice.studentId === child.id);
      const balance = childInvoices.reduce((sum, invoice) => sum + Math.max(invoice.amountCents - invoice.paidCents, 0), 0);
      const credit = data.credits.find((entry) => entry.studentId === child.id)?.amountCents || 0;
      return <article className="panel parent-child-card" key={child.id}>
        <p className="eyebrow">{child.admissionNo}</p><h2>{child.firstName} {child.lastName}</h2><p>{child.grade} · {child.className}</p>
        <div className="parent-child-stats"><div><small>Attendance (30 days)</small><strong>{attendance.length ? `${Math.round(present / attendance.length * 100)}%` : "—"}</strong></div><div><small>Net fees balance</small><strong>{money(Math.max(balance - credit, 0))}</strong></div><div><small>Account credit</small><strong>{money(credit)}</strong></div></div>
      </article>;
    })}</div>
    {!data.children.length && <div className="panel empty-state"><strong>No student profile is linked to this account</strong><span>Contact the school administrator to link your child.</span></div>}
    <div className="parent-portal-grid">
      <section className="panel list-panel"><div className="list-toolbar"><div><h2>Recent results &amp; CBC feedback</h2><p>Assessment records shared by teachers.</p></div></div><div className="parent-item-list">{data.results.map((result) => <article key={result.id}><strong>{result.title}</strong><span>{result.firstName} {result.lastName} · {String(result.details.subject || "Assessment")}</span><small>{String(result.details.cbcLevel || "")}{result.details.score !== undefined ? ` · ${result.details.score}%` : ""}{result.details.feedback ? ` · ${result.details.feedback}` : ""}</small></article>)}{!data.results.length && <p className="empty-inline">No results have been shared yet.</p>}</div></section>
      <section className="panel list-panel"><div className="list-toolbar"><div><h2>School announcements</h2><p>Notices shared with your family.</p></div></div><div className="parent-item-list">{data.announcements.map((notice) => <article key={notice.id}><strong>{notice.title}</strong><span>{String(notice.details.message || "")}</span><small>{dateLabel(notice.createdAt)}</small></article>)}{!data.announcements.length && <p className="empty-inline">No announcements at this time.</p>}</div></section>
    </div>
    <section className="panel list-panel parent-fees-panel"><div className="list-toolbar"><div><h2>Fee statements</h2><p>Invoices and balances for linked students.</p></div></div><div className="table-wrap"><table><thead><tr><th>STUDENT</th><th>DESCRIPTION</th><th>DUE DATE</th><th>AMOUNT</th><th>PAID</th><th>BALANCE</th></tr></thead><tbody>{data.invoices.map((invoice) => <tr key={invoice.id}><td>{invoice.firstName} {invoice.lastName}</td><td>{invoice.description}</td><td>{dateLabel(invoice.dueDate)}</td><td>{money(invoice.amountCents)}</td><td>{money(invoice.paidCents)}</td><td><strong>{money(Math.max(invoice.amountCents - invoice.paidCents, 0))}</strong></td></tr>)}</tbody></table></div></section>
    {!!data.receipts.length && <section className="panel list-panel parent-fees-panel"><div className="list-toolbar"><div><h2>Digital payment receipts</h2><p>M-Pesa Paybill / Till payments reconciled to your linked accounts.</p></div></div><div className="table-wrap"><table><thead><tr><th>RECEIPT</th><th>TRANSACTION</th><th>DATE</th><th>AMOUNT</th><th>APPLIED TO FEES</th></tr></thead><tbody>{data.receipts.map((receipt) => <tr key={receipt.transactionId}><td><strong>{receipt.receiptNo}</strong></td><td>{receipt.transactionId}</td><td>{new Date(receipt.receivedAt).toLocaleDateString()}</td><td>{money(receipt.amountCents)}</td><td>{money(receipt.appliedCents)}</td></tr>)}</tbody></table></div></section>}
    <section className="panel list-panel parent-appointments-panel"><div className="list-toolbar"><div><h2>Parent-teacher appointments</h2><p>Request a meeting and review scheduled appointments.</p></div><button className="button button-primary" disabled={!data.children.length} onClick={onBookAppointment}>＋ Request appointment</button></div><div className="parent-item-list">{data.appointments.map((appointment) => <article key={appointment.id}><strong>{appointment.title}</strong><span>{String(appointment.details.contactName || "School contact")} · {String(appointment.details.date || "")} at {String(appointment.details.time || "")}</span><small>{String(appointment.details.message || "")} · {String(appointment.details.status || "Scheduled")}</small></article>)}{!data.appointments.length && <p className="empty-inline">No appointments booked yet.</p>}</div></section>
  </>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="form-field"><span>{label}</span>{children}</label>;
}

function Modal({ title, subtitle, onClose, children }: { title: string; subtitle: string; onClose: () => void; children: ReactNode }) {
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><div><h2 id="modal-title">{title}</h2><p>{subtitle}</p></div><button className="modal-close" onClick={onClose} aria-label="Close dialog">×</button></div>{children}</section></div>;
}

export default App;
