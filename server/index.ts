import "dotenv/config";
import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { initializeDatabase, pool } from "./db.js";

const app = express();
const port = Number(process.env.PORT ?? 3001);
const jwtSecret = process.env.JWT_SECRET;
const allowedOrigins = (process.env.FRONTEND_ORIGIN ?? "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim());

if (!jwtSecret || jwtSecret.length < 32) {
  throw new Error("JWT_SECRET must be configured with at least 32 characters.");
}

app.use(helmet());
app.use(cors({ origin: allowedOrigins }));
app.use(express.json({ limit: "100kb" }));
app.use("/api/auth/login", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 }));

type Role = "admin" | "principal" | "teacher" | "finance";
type AuthRequest = Request & { user?: { id: number; email: string; name: string; role: Role } };

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(200),
});

function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  try {
    const claims = jwt.verify(token, jwtSecret!) as jwt.JwtPayload & {
      id: number;
      email: string;
      name: string;
      role: Role;
    };
    req.user = { id: claims.id, email: claims.email, name: claims.name, role: claims.role };
    next();
  } catch {
    res.status(401).json({ error: "Session is invalid or expired. Please sign in again." });
  }
}

function allowRoles(...roles: Role[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ error: "You do not have permission to perform this action." });
      return;
    }
    next();
  };
}

const asyncRoute = (handler: (req: AuthRequest, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req as AuthRequest, res)).catch(next);
  };

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

app.post("/api/auth/login", asyncRoute(async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a valid email address and password." });
    return;
  }
  const result = await pool.query(
    "SELECT id, email, password_hash, full_name, role FROM users WHERE email = $1",
    [parsed.data.email.toLowerCase()],
  );
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(parsed.data.password, user.password_hash))) {
    res.status(401).json({ error: "Email or password is incorrect." });
    return;
  }
  const profile = { id: user.id as number, email: user.email as string, name: user.full_name as string, role: user.role as Role };
  const token = jwt.sign(profile, jwtSecret!, { expiresIn: "8h", issuer: "mikasa-school" });
  res.json({ token, user: profile });
}));

app.get("/api/me", requireAuth, (req: AuthRequest, res) => res.json({ user: req.user }));

app.get("/api/summary", requireAuth, allowRoles("admin", "principal", "teacher", "finance"), asyncRoute(async (_req, res) => {
  const [students, attendance, fees] = await Promise.all([
    pool.query("SELECT COUNT(*)::int AS total FROM students"),
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'present')::int AS present,
              COUNT(*) FILTER (WHERE status = 'absent')::int AS absent
       FROM attendance WHERE attendance_date = CURRENT_DATE`,
    ),
    pool.query(
      `SELECT COALESCE(SUM(i.amount_cents - COALESCE(paid.total, 0)), 0)::bigint AS outstanding
       FROM invoices i
       LEFT JOIN (SELECT invoice_id, SUM(amount_cents) AS total FROM payments GROUP BY invoice_id) paid
         ON paid.invoice_id = i.id`,
    ),
  ]);
  res.json({
    students: students.rows[0].total,
    presentToday: attendance.rows[0].present,
    absentToday: attendance.rows[0].absent,
    outstandingCents: Number(fees.rows[0].outstanding),
  });
}));

app.get("/api/students", requireAuth, allowRoles("admin", "principal", "teacher"), asyncRoute(async (req, res) => {
  const search = String(req.query.search ?? "").trim().slice(0, 100);
  const result = await pool.query(
    `SELECT id, admission_no AS "admissionNo", first_name AS "firstName",
            last_name AS "lastName", grade, class_name AS "className",
            guardian_name AS "guardianName", guardian_phone AS "guardianPhone",
            enrolled_on AS "enrolledOn"
     FROM students
     WHERE ($1 = '' OR admission_no ILIKE '%' || $1 || '%' OR first_name ILIKE '%' || $1 || '%'
            OR last_name ILIKE '%' || $1 || '%' OR class_name ILIKE '%' || $1 || '%')
     ORDER BY last_name, first_name LIMIT 200`,
    [search],
  );
  res.json({ students: result.rows });
}));

const studentSchema = z.object({
  admissionNo: z.string().trim().min(1).max(30),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  grade: z.string().trim().min(1).max(40),
  className: z.string().trim().min(1).max(40),
  guardianName: z.string().trim().min(1).max(120),
  guardianPhone: z.string().trim().max(30).default(""),
});

app.post("/api/students", requireAuth, allowRoles("admin", "principal"), asyncRoute(async (req, res) => {
  const parsed = studentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Complete all required student details." });
    return;
  }
  const value = parsed.data;
  try {
    const result = await pool.query(
      `INSERT INTO students (admission_no, first_name, last_name, grade, class_name, guardian_name, guardian_phone)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, admission_no AS "admissionNo", first_name AS "firstName",
                 last_name AS "lastName", grade, class_name AS "className",
                 guardian_name AS "guardianName", guardian_phone AS "guardianPhone",
                 enrolled_on AS "enrolledOn"`,
      [value.admissionNo, value.firstName, value.lastName, value.grade, value.className, value.guardianName, value.guardianPhone],
    );
    res.status(201).json({ student: result.rows[0] });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      res.status(409).json({ error: "That admission number is already in use." });
      return;
    }
    throw error;
  }
}));

app.get("/api/attendance", requireAuth, allowRoles("admin", "principal", "teacher"), asyncRoute(async (req, res) => {
  const date = z.string().date().safeParse(req.query.date);
  const selectedDate = date.success ? date.data : new Date().toISOString().slice(0, 10);
  const result = await pool.query(
    `SELECT s.id AS "studentId", s.admission_no AS "admissionNo",
            s.first_name AS "firstName", s.last_name AS "lastName",
            s.class_name AS "className", a.status
     FROM students s LEFT JOIN attendance a ON a.student_id = s.id AND a.attendance_date = $1
     ORDER BY s.class_name, s.last_name, s.first_name LIMIT 300`,
    [selectedDate],
  );
  res.json({ date: selectedDate, attendance: result.rows });
}));

const attendanceSchema = z.object({
  date: z.string().date(),
  records: z.array(z.object({
    studentId: z.number().int().positive(),
    status: z.enum(["present", "absent", "late"]),
  })).min(1).max(300),
});

app.put("/api/attendance", requireAuth, allowRoles("admin", "principal", "teacher"), asyncRoute(async (req, res) => {
  const parsed = attendanceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Attendance data is invalid." });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const record of parsed.data.records) {
      await client.query(
        `INSERT INTO attendance (student_id, attendance_date, status, marked_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (student_id, attendance_date)
         DO UPDATE SET status = EXCLUDED.status, marked_by = EXCLUDED.marked_by`,
        [record.studentId, parsed.data.date, record.status, req.user!.id],
      );
    }
    await client.query("COMMIT");
    res.json({ saved: parsed.data.records.length });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.get("/api/invoices", requireAuth, allowRoles("admin", "principal", "finance"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT i.id, i.description, i.amount_cents AS "amountCents", i.due_date AS "dueDate",
            s.admission_no AS "admissionNo", s.first_name AS "firstName", s.last_name AS "lastName",
            COALESCE(SUM(p.amount_cents), 0)::int AS "paidCents"
     FROM invoices i JOIN students s ON s.id = i.student_id
     LEFT JOIN payments p ON p.invoice_id = i.id
     GROUP BY i.id, s.id ORDER BY i.due_date DESC, i.id DESC LIMIT 300`,
  );
  res.json({ invoices: result.rows });
}));

const invoiceSchema = z.object({
  studentId: z.number().int().positive(),
  description: z.string().trim().min(1).max(120),
  amountCents: z.number().int().positive().max(100_000_000),
  dueDate: z.string().date(),
});

app.post("/api/invoices", requireAuth, allowRoles("admin", "finance"), asyncRoute(async (req, res) => {
  const parsed = invoiceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a student, description, positive amount, and due date." });
    return;
  }
  const { studentId, description, amountCents, dueDate } = parsed.data;
  const result = await pool.query(
    `INSERT INTO invoices (student_id, description, amount_cents, due_date)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [studentId, description, amountCents, dueDate],
  );
  res.status(201).json({ id: result.rows[0].id });
}));

const paymentSchema = z.object({
  amountCents: z.number().int().positive(),
  reference: z.string().trim().max(80).default(""),
});

app.post("/api/invoices/:id/payments", requireAuth, allowRoles("admin", "finance"), asyncRoute(async (req, res) => {
  const invoiceId = Number(req.params.id);
  const parsed = paymentSchema.safeParse(req.body);
  if (!Number.isInteger(invoiceId) || invoiceId < 1 || !parsed.success) {
    res.status(400).json({ error: "Payment details are invalid." });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const invoice = await client.query("SELECT amount_cents FROM invoices WHERE id = $1 FOR UPDATE", [invoiceId]);
    if (invoice.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Invoice was not found." });
      return;
    }
    const paid = await client.query("SELECT COALESCE(SUM(amount_cents), 0)::int AS total FROM payments WHERE invoice_id = $1", [invoiceId]);
    const remaining = invoice.rows[0].amount_cents - paid.rows[0].total;
    if (parsed.data.amountCents > remaining) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: "Payment exceeds the remaining invoice balance." });
      return;
    }
    await client.query(
      "INSERT INTO payments (invoice_id, amount_cents, reference, received_by) VALUES ($1, $2, $3, $4)",
      [invoiceId, parsed.data.amountCents, parsed.data.reference, req.user!.id],
    );
    await client.query("COMMIT");
    res.status(201).json({ remainingCents: remaining - parsed.data.amountCents });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.use("/api", (_req, res) => res.status(404).json({ error: "API endpoint not found." }));
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("API request failed:", error);
  res.status(500).json({ error: "An unexpected server error occurred." });
});

await initializeDatabase();
app.listen(port, "0.0.0.0", () => console.log(`Mikasa API listening on port ${port}`));
