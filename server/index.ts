import "dotenv/config";
import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { asyncRoute, requireAuth, signToken, type AuthRequest, type Role } from "./auth.js";
import { initializeDatabase, pool } from "./db.js";
import { allow } from "./permissions.js";
import { attendanceRouter } from "./routes/attendance.js";
import { boardingRouter } from "./routes/boarding.js";
import { classesRouter } from "./routes/classes.js";
import { communicationRouter } from "./routes/communication.js";
import { dashboardRouter } from "./routes/dashboard.js";
import { examsRouter } from "./routes/exams.js";
import { feesRouter } from "./routes/fees.js";
import { libraryRouter } from "./routes/library.js";
import { portalRouter } from "./routes/portal.js";
import { reportsRouter } from "./routes/reports.js";
import { staffRouter } from "./routes/staff.js";
import { studentsRouter } from "./routes/students.js";
import { transportRouter } from "./routes/transport.js";
import { usersRouter } from "./routes/users.js";

const app = express();
const port = Number(process.env.PORT ?? 3001);
const allowedOrigins = (process.env.FRONTEND_ORIGIN ?? "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim());

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must be configured with at least 32 characters.");
}

app.use(helmet());
app.use(cors({ origin: allowedOrigins }));
app.use(express.json({ limit: "200kb" }));
app.use("/api/auth/login", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 }));

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(200),
});

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

app.post("/api/auth/login", asyncRoute(async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a valid email address and password." });
    return;
  }
  const result = await pool.query(
    "SELECT id, email, password_hash, full_name, role, active FROM users WHERE email = $1",
    [parsed.data.email.toLowerCase()],
  );
  const user = result.rows[0];
  if (!user || !user.active || !(await bcrypt.compare(parsed.data.password, user.password_hash))) {
    res.status(401).json({ error: "Email or password is incorrect." });
    return;
  }
  const profile = { id: user.id as number, email: user.email as string, name: user.full_name as string, role: user.role as Role };
  res.json({ token: signToken(profile), user: profile });
}));

app.use("/api", requireAuth);

app.get("/api/me", (req: AuthRequest, res) => res.json({ user: req.user }));

/** Light summary used for teacher and finance home screens. */
app.get("/api/summary", allow("students", "read"), asyncRoute(async (_req, res) => {
  const [students, attendance, fees] = await Promise.all([
    pool.query("SELECT COUNT(*)::int AS total FROM students WHERE status = 'active'"),
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'present')::int AS present,
              COUNT(*) FILTER (WHERE status = 'absent')::int AS absent,
              COUNT(*) FILTER (WHERE status = 'late')::int AS late
       FROM attendance WHERE attendance_date = CURRENT_DATE`,
    ),
    pool.query(
      `SELECT COALESCE(SUM(GREATEST(i.amount_cents - COALESCE(paid.total, 0), 0)), 0)::float8 AS outstanding
       FROM invoices i
       LEFT JOIN (SELECT invoice_id, SUM(amount_cents) AS total FROM payments GROUP BY invoice_id) paid
         ON paid.invoice_id = i.id`,
    ),
  ]);
  res.json({
    students: students.rows[0].total,
    presentToday: attendance.rows[0].present,
    absentToday: attendance.rows[0].absent,
    lateToday: attendance.rows[0].late,
    outstandingCents: fees.rows[0].outstanding,
  });
}));

app.use("/api/students", studentsRouter);
app.use("/api/attendance", attendanceRouter);
app.use("/api/transport", transportRouter);
app.use("/api/boarding", boardingRouter);
app.use("/api/library", libraryRouter);
app.use("/api/communication", communicationRouter);
app.use("/api/portal", portalRouter);
app.use("/api/reports", reportsRouter);
app.use("/api", feesRouter);
app.use("/api", examsRouter);
app.use("/api", staffRouter);
app.use("/api", classesRouter);
app.use("/api", dashboardRouter);
app.use("/api", usersRouter);

app.use("/api", (_req, res) => res.status(404).json({ error: "API endpoint not found." }));
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("API request failed:", error);
  res.status(500).json({ error: "An unexpected server error occurred." });
});

await initializeDatabase();
app.listen(port, "0.0.0.0", () => console.log(`Mikasa API listening on port ${port}`));
