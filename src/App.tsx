import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import mikasaLogoDark from "./assets/mikasa-labs-dark.png";
import mikasaLogoLight from "./assets/mikasa-labs-light.png";
import { AppContext, request, useApp as useCtx, type Ctx, type Level, type Perms, type User } from "./api";
import { Field } from "./ui";
import AttendancePage from "./pages/Attendance";
import ClassesPage from "./pages/Classes";
import CommunicationPage from "./pages/Communication";
import DashboardPage from "./pages/Dashboard";
import ExamsPage from "./pages/Exams";
import FeesPage from "./pages/Fees";
import LibraryPage from "./pages/Library";
import PortalPage from "./pages/Portal";
import ReportsPage from "./pages/Reports";
import { BoardingPage, TransportPage } from "./pages/Services";
import StaffPage from "./pages/Staff";
import StudentsPage from "./pages/Students";
import UsersPage from "./pages/Users";

type PageDef = { name: string; icon: string; module?: string; description: string; render: (go: (page: string) => void) => ReactNode };

const STAFF_PAGES: PageDef[] = [
  { name: "Dashboard", icon: "⌂", description: "Students, fees, attendance and performance at a glance.", render: (go) => <DashboardPage go={go} /> },
  { name: "Students", icon: "▤", module: "students", description: "Registration, admissions, profiles and guardian details.", render: () => <StudentsPage /> },
  { name: "Fees", icon: "◉", module: "fees", description: "Fee structures, invoices, payments, receipts, balances and arrears.", render: () => <FeesPage /> },
  { name: "Attendance", icon: "◷", module: "attendance", description: "Record daily attendance by class.", render: () => <AttendancePage /> },
  { name: "Exams & CBC", icon: "✎", module: "exams", description: "Marks entry, CBC grading and report cards.", render: () => <ExamsPage /> },
  { name: "Classes & Timetable", icon: "▦", module: "classes", description: "Classes, streams, subjects and timetables.", render: () => <ClassesPage /> },
  { name: "Teachers & Staff", icon: "☺", module: "staff", description: "Staff records, subjects and assigned classes.", render: () => <StaffPage /> },
  { name: "Transport", icon: "⇄", module: "transport", description: "Bus routes, students on transport and transport fees.", render: () => <TransportPage /> },
  { name: "Boarding", icon: "▥", module: "boarding", description: "Dorms, boarders and boarding fees.", render: () => <BoardingPage /> },
  { name: "Library", icon: "❏", module: "library", description: "Books, borrowing and returns.", render: () => <LibraryPage /> },
  { name: "Communication", icon: "✉", module: "communication", description: "SMS and in-app notifications to parents.", render: () => <CommunicationPage /> },
  { name: "Reports", icon: "▲", module: "reports", description: "Fees, attendance, exams and student reports.", render: () => <ReportsPage /> },
  { name: "Users & Roles", icon: "⚙", module: "users", description: "Accounts, role permissions and the audit log.", render: () => <UsersPage /> },
];
const PARENT_PAGES: PageDef[] = [{ name: "My Children", icon: "☺", description: "Fees, attendance, results and school notices.", render: () => <PortalPage /> }];

function App() {
  const [token, setToken] = useState(() => localStorage.getItem("mikasa-token") || "");
  const [user, setUser] = useState<User | null>(() => {
    try { const saved = localStorage.getItem("mikasa-user"); return saved ? JSON.parse(saved) as User : null; } catch { return null; }
  });
  const [perms, setPerms] = useState<Perms | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const signOut = useCallback(() => {
    localStorage.removeItem("mikasa-token"); localStorage.removeItem("mikasa-user");
    setToken(""); setUser(null); setPerms(null);
  }, []);

  const fail = useCallback((reason: unknown) => {
    const message = reason instanceof Error ? reason.message : "Something went wrong.";
    if (message.includes("Session is invalid") || message.includes("Authentication required")) { signOut(); return; }
    setNotice(""); setError(message);
  }, [signOut]);
  const notify = useCallback((message: string) => { setError(""); setNotice(message); }, []);

  useEffect(() => {
    if (!token) return;
    request<{ permissions: Perms }>("/permissions", token).then((r) => setPerms(r.permissions)).catch(fail);
  }, [token, fail]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), Math.max(3500, notice.length * 70));
    return () => window.clearTimeout(timer);
  }, [notice]);

  const ctx: Ctx | null = useMemo(() => {
    if (!token || !user || !perms) return null;
    return {
      user, perms, notify, fail,
      can: (module: string, level: Level = "read") => Boolean(perms[module]?.[level].includes(user.role)),
      api: <T,>(path: string, init?: { method?: string; body?: unknown }) => request<T>(path, token, init),
    };
  }, [token, user, perms, notify, fail]);

  if (!token || !user) return <Login onSignedIn={(t, u) => { localStorage.setItem("mikasa-token", t); localStorage.setItem("mikasa-user", JSON.stringify(u)); setToken(t); setUser(u); setError(""); }} />;
  if (!ctx) return <div className="boot">{error ? <div className="alert alert-error">{error} <button className="button button-secondary" onClick={signOut}>Sign in again</button></div> : "Loading your workspace…"}</div>;
  return <AppContext.Provider value={ctx}><Shell error={error} notice={notice} clear={() => { setError(""); setNotice(""); }} signOut={signOut} /></AppContext.Provider>;
}

function Shell({ error, notice, clear, signOut }: { error: string; notice: string; clear: () => void; signOut: () => void }) {
  const { user, can } = useCtx();
  const pages = useMemo(() => (user.role === "parent" ? PARENT_PAGES : STAFF_PAGES.filter((p) => !p.module || can(p.module, "read"))), [user.role, can]);
  const fromHash = () => decodeURIComponent(window.location.hash.slice(1));
  const [page, setPage] = useState(() => pages.find((p) => p.name === fromHash())?.name ?? pages[0].name);
  useEffect(() => { const onHash = () => { const p = pages.find((x) => x.name === fromHash()); if (p) setPage(p.name); }; window.addEventListener("hashchange", onHash); return () => window.removeEventListener("hashchange", onHash); }, [pages]);
  const go = (name: string) => { if (pages.some((p) => p.name === name)) { setPage(name); window.location.hash = encodeURIComponent(name); clear(); } };
  const current = pages.find((p) => p.name === page) ?? pages[0];
  const initials = user.name.split(" ").map((w) => w[0]).slice(0, 2).join("");

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand-lockup"><img className="brand-lockup-logo" src={mikasaLogoLight} alt="Mikasa Labs Limited" /><strong className="brand-product-name">School Management System</strong></div>
      <p className="nav-label">{user.role === "parent" ? "PARENT PORTAL" : "WORKSPACE"}</p>
      <nav className="main-nav" aria-label="Main navigation">
        {pages.map((p) => <button key={p.name} className={`nav-item ${current.name === p.name ? "active" : ""}`} onClick={() => go(p.name)}><span className="nav-icon">{p.icon}</span>{p.name}</button>)}
      </nav>
      <div className="sidebar-bottom">
        <div className="sidebar-note"><span className="note-dot" /><div><strong>Mikasa Labs Limited</strong><small>Technology without limits</small></div></div>
        <button className="profile-button" onClick={signOut} title="Sign out"><div className="user-avatar">{initials}</div><div className="profile-copy"><strong>{user.name}</strong><small>{user.role}</small></div><span className="logout-icon">↪</span></button>
      </div>
    </aside>
    <main className="main-area">
      <header className="topbar"><div className="breadcrumb">School <span>/</span> <strong>{current.name}</strong></div><div className="topbar-right"><span className="today-label">{new Date().toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long" })}</span><div className="top-avatar">{initials}</div></div></header>
      <section className="page-content">
        <div className="welcome-row"><div><p className="eyebrow">{current.name === "Dashboard" ? "YOUR SCHOOL AT A GLANCE" : "SCHOOL WORKSPACE"}</p><h1>{current.name === "Dashboard" ? `Good day, ${user.name.split(" ")[0]}` : current.name}</h1><p className="page-subtitle">{current.description}</p></div></div>
        {error && <div className="alert alert-error" role="alert"><span>!</span>{error}<button onClick={clear} aria-label="Dismiss error">×</button></div>}
        {notice && <div className="alert alert-success" role="status"><span>✓</span>{notice}<button onClick={clear} aria-label="Dismiss message">×</button></div>}
        <div key={current.name}>{current.render(go)}</div>
        <footer className="page-footer"><span>School Management System</span><span>Keep student information private and secure.</span></footer>
      </section>
    </main>
  </div>;
}


function Login({ onSignedIn }: { onSignedIn: (token: string, user: User) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Sign in failed.");
      onSignedIn(result.token as string, result.user as User);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to connect. Please try again."); } finally { setBusy(false); }
  }

  return <div className="login-screen">
    <div className="login-decoration"><div className="login-orbit orbit-one" /><div className="login-orbit orbit-two" /><div className="login-decoration-content"><img className="mikasa-logo" src={mikasaLogoDark} alt="Mikasa Labs Limited — Technology Without Limits" /><h2>Every school day,<br />a little more organized.</h2><p>One calm place to manage the details that help students thrive.</p><div className="login-decoration-foot"><span>01</span><div /><span>School operations, made clear</span></div></div></div>
    <main className="login-panel">
      <div className="mobile-brand"><img src={mikasaLogoLight} alt="Mikasa Labs Limited" /><strong>School Management System</strong></div>
      <div className="login-card"><p className="eyebrow">SCHOOL MANAGEMENT SYSTEM</p><h1>Sign in to your school</h1><p className="login-subtitle">Staff and parents sign in here.</p>
        {error && <div className="alert alert-error" role="alert"><span>!</span>{error}</div>}
        <form className="login-form" onSubmit={(event) => void submit(event)}>
          <Field label="Email"><input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@school.edu" /></Field>
          <Field label="Password"><input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" /></Field>
          <button className="button button-primary login-submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}<span>→</span></button>
        </form><p className="login-security"><span>●</span> Your school data is protected with secure sign-in.</p>
      </div>
      <div className="login-footer"><span>© {new Date().getFullYear()} Mikasa Labs Limited</span><span>Technology without limits</span></div>
    </main>
  </div>;
}

export default App;
