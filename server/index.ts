import "dotenv/config";
import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { SCHOOL_MODULES, type SchoolModule, type SchoolRole } from "../shared/modules.js";
import { initializeDatabase, pool } from "./db.js";

const app = express();
const port = Number(process.env.PORT ?? 3001);
const jwtSecret = process.env.JWT_SECRET;
const dataEncryptionKeyHex = process.env.DATA_ENCRYPTION_KEY;
const allowedOrigins = (process.env.FRONTEND_ORIGIN ?? "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim());

if (!jwtSecret || jwtSecret.length < 32) {
  throw new Error("JWT_SECRET must be configured with at least 32 characters.");
}
if (!dataEncryptionKeyHex || !/^[0-9a-f]{64}$/i.test(dataEncryptionKeyHex)) {
  throw new Error("DATA_ENCRYPTION_KEY must be configured as 64 hexadecimal characters.");
}
const dataEncryptionKey = Buffer.from(dataEncryptionKeyHex, "hex");

app.use(helmet());
app.use(cors({ origin: allowedOrigins }));
app.use(express.json({ limit: "100kb" }));
app.use("/api/auth/login", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 }));

type Role = SchoolRole;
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
    if (!Number.isInteger(claims.id) || !["admin", "principal", "teacher", "finance", "parent"].includes(claims.role)) {
      res.status(401).json({ error: "Session is invalid or expired. Please sign in again." });
      return;
    }
    void pool.query("SELECT email, full_name, role FROM users WHERE id = $1", [claims.id])
      .then((result) => {
        const account = result.rows[0];
        if (!account || account.role !== claims.role) {
          res.status(401).json({ error: "Your account permissions changed. Please sign in again." });
          return;
        }
        req.user = { id: claims.id, email: account.email, name: account.full_name, role: account.role as Role };
        next();
      })
      .catch(next);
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

function findModule(moduleKey: unknown) {
  return SCHOOL_MODULES.find((module) => module.key === moduleKey);
}

function canReadModule(role: Role, module: SchoolModule) {
  return module.readRoles.includes(role);
}

function canWriteModule(role: Role, module: SchoolModule) {
  return module.writeRoles.includes(role);
}

function validateCompletedWorkflow(moduleKey: string, status: string, fields: Record<string, string | number | boolean>) {
  if (moduleKey === "clearance" && status === "completed") {
    const pending = ["libraryClearance", "labClearance", "sportsClearance", "boardingClearance", "financeClearance"]
      .filter((key) => fields[key] !== "Cleared");
    if (pending.length) return `Complete all clearance checks first: ${pending.join(", ")}.`;
  }
  return null;
}

const moduleRecordSchema = z.object({
  moduleKey: z.string().min(1).max(60),
  title: z.string().trim().min(1).max(160),
  status: z.enum(["open", "in_progress", "completed"]).default("open"),
  studentId: z.number().int().positive().nullable().optional(),
  fields: z.record(z.string(), z.union([z.string().max(2000), z.number().finite(), z.boolean()])).default({}),
});

function validateModuleFields(module: SchoolModule, fields: Record<string, string | number | boolean>) {
  const knownFields = new Set(module.fields.map((field) => field.key));
  for (const [key, value] of Object.entries(fields)) {
    if (!knownFields.has(key)) return `Unknown field "${key}".`;
    const definition = module.fields.find((field) => field.key === key)!;
    if (typeof value === "string" && !value.trim() && !definition.required) continue;
    if (definition.type === "number" && !Number.isFinite(Number(value))) return `${definition.label} must be a number.`;
    if (definition.type === "date" && !z.string().date().safeParse(String(value)).success) return `${definition.label} must be a valid date.`;
    if (definition.type === "email" && !z.string().email().safeParse(String(value)).success) return `${definition.label} must be a valid email address.`;
    if (definition.type === "url" && !z.string().url().safeParse(String(value)).success) return `${definition.label} must be a valid URL.`;
    if (definition.type === "select" && !definition.options?.includes(String(value))) return `Choose a valid ${definition.label.toLowerCase()}.`;
    if (definition.type === "student" && !Number.isInteger(Number(value))) return "Choose a valid student.";
  }
  for (const definition of module.fields) {
    if (definition.required && (fields[definition.key] === undefined || String(fields[definition.key]).trim() === "")) {
      return `${definition.label} is required.`;
    }
  }
  if (module.key === "assessments" && fields.score !== undefined && (Number(fields.score) < 0 || Number(fields.score) > 100)) {
    return "Assessment score must be between 0 and 100.";
  }
  if (module.key === "timetable") {
    const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (!timePattern.test(String(fields.startTime)) || !timePattern.test(String(fields.endTime)) || String(fields.startTime) >= String(fields.endTime)) {
      return "Enter a valid lesson time range using HH:MM.";
    }
  }
  if (module.key === "library" && fields.recordType === "Catalogue" && (!Number.isInteger(Number(fields.copies)) || Number(fields.copies) < 1)) {
    return "A catalogue record must include at least one available copy.";
  }
  if (module.key === "library" && fields.recordType === "Borrowed" && (!fields.studentId || !fields.dueDate)) {
    return "A book loan must be linked to a student and have a due date.";
  }
  if (module.key === "library" && fields.recordType === "Returned" && !fields.returnedOn) {
    return "Enter the return date before marking a book as returned.";
  }
  return null;
}

const sensitiveModules = new Set(["health", "counseling"]);

function encryptSensitivePayload(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", dataEncryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return JSON.stringify({
    encrypted: true,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: ciphertext.toString("base64"),
  });
}

function decryptSensitivePayload(stored: unknown) {
  if (typeof stored !== "object" || stored === null || !("encrypted" in stored) || stored.encrypted !== true
    || !("iv" in stored) || typeof stored.iv !== "string"
    || !("tag" in stored) || typeof stored.tag !== "string"
    || !("data" in stored) || typeof stored.data !== "string") {
    throw new Error("Sensitive school record is not stored in the expected encrypted format.");
  }
  const decipher = createDecipheriv("aes-256-gcm", dataEncryptionKey, Buffer.from(stored.iv, "base64"));
  decipher.setAuthTag(Buffer.from(stored.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(stored.data, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

function storeModuleDetails(moduleKey: string, fields: Record<string, string | number | boolean>) {
  const value = JSON.stringify(fields);
  return sensitiveModules.has(moduleKey) ? encryptSensitivePayload(value) : value;
}

function storeModuleTitle(moduleKey: string, title: string) {
  return sensitiveModules.has(moduleKey) ? encryptSensitivePayload(title) : title;
}

async function enqueueCommunicationSms(
  client: PoolClient,
  recordId: number | string,
  studentId: number | null,
  fields: Record<string, string | number | boolean>,
) {
  if (fields.channel !== "SMS" || fields.deliveryStatus !== "Queued") return 0;
  const targets = await client.query(
    `SELECT id, guardian_phone FROM students
     WHERE guardian_phone <> '' AND ($1::int IS NULL OR id = $1)
     ORDER BY id LIMIT 300`,
    [studentId],
  );
  let queued = 0;
  for (const target of targets.rows) {
    const result = await client.query(
      `INSERT INTO notification_queue (student_id, school_record_id, recipient, channel, message, dedupe_key)
       VALUES ($1, $2, $3, 'sms', $4, $5)
       ON CONFLICT (dedupe_key) DO NOTHING
       RETURNING id`,
      [target.id, recordId, target.guardian_phone, String(fields.message), `communication:${recordId}:${target.id}`],
    );
    if (result.rowCount) queued += 1;
  }
  return queued;
}

function loadModuleDetails(moduleKey: string, stored: unknown) {
  if (!sensitiveModules.has(moduleKey)) return stored as Record<string, string | number | boolean>;
  return JSON.parse(decryptSensitivePayload(stored)) as Record<string, string | number | boolean>;
}

function loadModuleTitle(moduleKey: string, stored: string) {
  return sensitiveModules.has(moduleKey) ? decryptSensitivePayload(JSON.parse(stored)) : stored;
}

async function dispatchPendingSms(retryFailed = false) {
  await pool.query(
    `UPDATE notification_queue SET status = 'pending', updated_at = NOW()
     WHERE status = 'sending' AND updated_at < NOW() - INTERVAL '15 minutes'`,
  );
  const gatewayUrl = process.env.SMS_GATEWAY_URL;
  const gatewayToken = process.env.SMS_GATEWAY_TOKEN;
  if (!gatewayUrl && !gatewayToken) {
    const queued = await pool.query("SELECT COUNT(*)::int AS total FROM notification_queue WHERE status = 'pending'");
    return { sent: 0, failed: 0, pending: queued.rows[0].total as number, configured: false };
  }
  if (!gatewayUrl || !gatewayToken) throw new Error("SMS_GATEWAY_URL and SMS_GATEWAY_TOKEN must both be configured.");
  const parsedUrl = new URL(gatewayUrl);
  if (parsedUrl.protocol !== "https:" && !(parsedUrl.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsedUrl.hostname))) {
    throw new Error("SMS gateway must use HTTPS except for a local development endpoint.");
  }
  const client = await pool.connect();
  let notifications: { id: string; recipient: string; message: string; school_record_id: string | null }[];
  try {
    await client.query("BEGIN");
    const claimed = await client.query(
      `WITH candidates AS (
         SELECT id FROM notification_queue WHERE status = ANY($1::text[])
         ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 25
       )
       UPDATE notification_queue n SET status = 'sending', updated_at = NOW()
       FROM candidates c WHERE n.id = c.id
       RETURNING n.id, n.recipient, n.message, n.school_record_id`,
      [retryFailed ? ["pending", "failed"] : ["pending"]],
    );
    notifications = claimed.rows;
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  let sent = 0;
  let failed = 0;
  for (const notification of notifications) {
    try {
      const response = await fetch(gatewayUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${gatewayToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ to: notification.recipient, from: process.env.SMS_SENDER_ID || "", message: notification.message }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`SMS gateway returned HTTP ${response.status}.`);
      await pool.query("UPDATE notification_queue SET status = 'sent', sent_at = NOW(), failure_reason = '', updated_at = NOW() WHERE id = $1", [notification.id]);
      if (notification.school_record_id) {
        await pool.query(
          `UPDATE school_records r
           SET details = jsonb_set(r.details, '{deliveryStatus}', to_jsonb((
             SELECT CASE
               WHEN BOOL_AND(n.status = 'sent') THEN 'Sent'
               WHEN BOOL_AND(n.status IN ('sent', 'failed')) AND BOOL_OR(n.status = 'failed') THEN 'Failed'
               ELSE 'Queued'
             END
             FROM notification_queue n WHERE n.school_record_id = r.id
           )))
           WHERE r.id = $1`,
          [notification.school_record_id],
        );
      }
      sent += 1;
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 250) : "SMS delivery failed.";
      await pool.query("UPDATE notification_queue SET status = 'failed', failure_reason = $2, updated_at = NOW() WHERE id = $1", [notification.id, reason]);
      if (notification.school_record_id) {
        await pool.query(
          `UPDATE school_records r
           SET details = jsonb_set(r.details, '{deliveryStatus}', to_jsonb((
             SELECT CASE
               WHEN BOOL_AND(n.status = 'sent') THEN 'Sent'
               WHEN BOOL_AND(n.status IN ('sent', 'failed')) AND BOOL_OR(n.status = 'failed') THEN 'Failed'
               ELSE 'Queued'
             END
             FROM notification_queue n WHERE n.school_record_id = r.id
           )))
           WHERE r.id = $1`,
          [notification.school_record_id],
        );
      }
      console.error(`SMS delivery failed for notification ${notification.id}: ${reason}`);
      failed += 1;
    }
  }
  const pending = await pool.query("SELECT COUNT(*)::int AS total FROM notification_queue WHERE status = 'pending'");
  return { sent, failed, pending: pending.rows[0].total as number, configured: true };
}

async function queueScheduledFeeReminders() {
  const overdue = await pool.query(
    `SELECT i.id AS "invoiceId", i.student_id AS "studentId", s.first_name AS "firstName",
            s.last_name AS "lastName", s.guardian_phone AS "guardianPhone",
            (CURRENT_DATE - i.due_date)::int AS "daysOverdue",
            (i.amount_cents - COALESCE(SUM(p.amount_cents), 0))::int AS "balanceCents"
     FROM invoices i JOIN students s ON s.id = i.student_id
     LEFT JOIN payments p ON p.invoice_id = i.id
     GROUP BY i.id, s.id
     HAVING i.amount_cents > COALESCE(SUM(p.amount_cents), 0)
       AND (CURRENT_DATE - i.due_date)::int IN (30, 60, 90)
       AND s.guardian_phone <> ''
     ORDER BY i.due_date LIMIT 500`,
  );
  if (!overdue.rowCount) return 0;
  const account = await pool.query("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
  if (!account.rowCount) throw new Error("No administrator is available to record automated fee reminders.");
  const client = await pool.connect();
  let queued = 0;
  try {
    await client.query("BEGIN");
    for (const invoice of overdue.rows) {
      const daysOverdue = Number(invoice.daysOverdue);
      const formattedBalance = new Intl.NumberFormat("en-KE", {
        style: "currency",
        currency: process.env.CURRENCY || "KES",
        maximumFractionDigits: 0,
      }).format(Number(invoice.balanceCents) / 100);
      const message = `Fee reminder: ${invoice.firstName} ${invoice.lastName} has an overdue school balance of ${formattedBalance}. Please contact the school bursar.`;
      const notice = await client.query(
        `INSERT INTO school_records (module_key, title, status, student_id, details, created_by, updated_by, dedupe_key)
         VALUES ('communications', 'Fee balance reminder', 'completed', $1, $2::jsonb, $3, $3, $4)
         ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
        [
          invoice.studentId,
          JSON.stringify({ audience: "Parent / guardian", channel: "In-app", sendOn: new Date().toISOString().slice(0, 10), deliveryStatus: "Sent", message }),
          account.rows[0].id,
          `fee-reminder-inapp:${invoice.invoiceId}:${daysOverdue}`,
        ],
      );
      if (!notice.rowCount) continue;
      await client.query(
        `INSERT INTO notification_queue (student_id, school_record_id, recipient, channel, message, dedupe_key)
         VALUES ($1, $2, $3, 'sms', $4, $5)
         ON CONFLICT (dedupe_key) DO NOTHING`,
        [invoice.studentId, notice.rows[0].id, invoice.guardianPhone, message, `fee-reminder-sms:${invoice.invoiceId}:${daysOverdue}`],
      );
      queued += 1;
    }
    if (queued) {
      await client.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details)
         VALUES ($1, 'fees.reminders.queued', 'notification_queue', 'scheduled', $2::jsonb)`,
        [account.rows[0].id, JSON.stringify({ count: queued })],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return queued;
}

async function recordAudit(
  client: PoolClient,
  req: AuthRequest,
  action: string,
  entityType: string,
  entityId: string | number,
  details: Record<string, string | number>,
) {
  await client.query(
    `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
    [req.user!.id, action, entityType, String(entityId), JSON.stringify(details), req.ip, req.get("user-agent")?.slice(0, 500) ?? ""],
  );
}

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

app.get("/api/users", requireAuth, allowRoles("admin"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT id, email, full_name AS "fullName", role, created_at AS "createdAt"
     FROM users ORDER BY full_name LIMIT 500`,
  );
  res.json({ users: result.rows });
}));

const userCreateSchema = z.object({
  email: z.string().email().max(254),
  fullName: z.string().trim().min(1).max(120),
  password: z.string().min(12).max(200),
  role: z.enum(["admin", "principal", "teacher", "finance", "parent"]),
  studentIds: z.array(z.number().int().positive()).max(50).default([]),
});

app.post("/api/users", requireAuth, allowRoles("admin"), asyncRoute(async (req, res) => {
  const parsed = userCreateSchema.safeParse(req.body);
  if (!parsed.success || (parsed.success && parsed.data.role === "parent" && !parsed.data.studentIds.length)) {
    res.status(400).json({ error: "Enter a valid user profile; parent accounts must be linked to at least one student." });
    return;
  }
  const value = parsed.data;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const uniqueStudentIds = [...new Set(value.studentIds)];
    if (value.role === "parent") {
      const studentsResult = await client.query("SELECT id FROM students WHERE id = ANY($1::int[])", [uniqueStudentIds]);
      if (studentsResult.rowCount !== uniqueStudentIds.length) {
        await client.query("ROLLBACK");
        res.status(400).json({ error: "Every parent account must link to existing student records." });
        return;
      }
    } else if (uniqueStudentIds.length) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: "Only parent accounts can be linked to students." });
      return;
    }
    const passwordHash = await bcrypt.hash(value.password, 12);
    const created = await client.query(
      `INSERT INTO users (email, password_hash, full_name, role)
       VALUES ($1, $2, $3, $4)
       RETURNING id, email, full_name AS "fullName", role, created_at AS "createdAt"`,
      [value.email.toLowerCase(), passwordHash, value.fullName, value.role],
    );
    if (value.role === "parent") {
      for (const studentId of uniqueStudentIds) {
        await client.query("INSERT INTO parent_students (parent_user_id, student_id) VALUES ($1, $2)", [created.rows[0].id, studentId]);
      }
    }
    await recordAudit(client, req, "user.created", "user", created.rows[0].id, { role: value.role });
    await client.query("COMMIT");
    res.status(201).json({ user: created.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      res.status(409).json({ error: "That email address already has an account." });
      return;
    }
    throw error;
  } finally {
    client.release();
  }
}));

const userRoleSchema = z.object({ role: z.enum(["admin", "principal", "teacher", "finance", "parent"]) });

app.patch("/api/users/:id/role", requireAuth, allowRoles("admin"), asyncRoute(async (req, res) => {
  const userId = z.coerce.number().int().positive().safeParse(req.params.id);
  const parsed = userRoleSchema.safeParse(req.body);
  if (!userId.success || !parsed.success) {
    res.status(400).json({ error: "User role details are invalid." });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const target = await client.query("SELECT role FROM users WHERE id = $1 FOR UPDATE", [userId.data]);
    if (!target.rowCount) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "User account was not found." });
      return;
    }
    if (target.rows[0].role === "admin" && parsed.data.role !== "admin") {
      const admins = await client.query("SELECT COUNT(*)::int AS total FROM users WHERE role = 'admin'");
      if (admins.rows[0].total < 2) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "The school must retain at least one administrator." });
        return;
      }
    }
    if (parsed.data.role === "parent") {
      const links = await client.query("SELECT 1 FROM parent_students WHERE parent_user_id = $1 LIMIT 1", [userId.data]);
      if (!links.rowCount) {
        await client.query("ROLLBACK");
        res.status(400).json({ error: "Link at least one student before assigning the parent role." });
        return;
      }
    }
    await client.query("UPDATE users SET role = $2 WHERE id = $1", [userId.data, parsed.data.role]);
    await recordAudit(client, req, "user.role.updated", "user", userId.data, { role: parsed.data.role });
    await client.query("COMMIT");
    res.json({ updated: true });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.get("/api/parent/overview", requireAuth, allowRoles("parent"), asyncRoute(async (req, res) => {
  const linked = await pool.query(
    `SELECT s.id, s.admission_no AS "admissionNo", s.first_name AS "firstName",
            s.last_name AS "lastName", s.grade, s.class_name AS "className"
     FROM parent_students ps JOIN students s ON s.id = ps.student_id
     WHERE ps.parent_user_id = $1 ORDER BY s.last_name, s.first_name`,
    [req.user!.id],
  );
  const studentIds = linked.rows.map((row) => row.id as number);
  if (!studentIds.length) {
    res.json({ children: [], invoices: [], attendance: [], results: [], announcements: [], credits: [], receipts: [], appointments: [] });
    return;
  }
  const [invoices, attendance, results, announcements, credits, receipts, appointments] = await Promise.all([
    pool.query(
      `SELECT i.id, i.description, i.amount_cents AS "amountCents", i.due_date AS "dueDate",
              COALESCE(SUM(p.amount_cents), 0)::int AS "paidCents", s.id AS "studentId",
              s.first_name AS "firstName", s.last_name AS "lastName"
       FROM invoices i JOIN students s ON s.id = i.student_id
       LEFT JOIN payments p ON p.invoice_id = i.id
       WHERE i.student_id = ANY($1::int[])
       GROUP BY i.id, s.id ORDER BY i.due_date DESC LIMIT 300`,
      [studentIds],
    ),
    pool.query(
      `SELECT s.id AS "studentId", s.first_name AS "firstName", s.last_name AS "lastName",
              a.attendance_date AS date, a.status
       FROM attendance a JOIN students s ON s.id = a.student_id
       WHERE a.student_id = ANY($1::int[]) AND a.attendance_date >= CURRENT_DATE - INTERVAL '30 days'
       ORDER BY a.attendance_date DESC LIMIT 300`,
      [studentIds],
    ),
    pool.query(
      `SELECT r.id, r.student_id AS "studentId", s.first_name AS "firstName", s.last_name AS "lastName",
              r.title, r.details, r.created_at AS "createdAt"
       FROM school_records r JOIN students s ON s.id = r.student_id
       WHERE r.module_key = 'assessments' AND r.student_id = ANY($1::int[]) AND r.archived_at IS NULL
       ORDER BY r.created_at DESC LIMIT 300`,
      [studentIds],
    ),
    pool.query(
      `SELECT r.id, r.title, r.details, r.created_at AS "createdAt"
       FROM school_records r
       WHERE r.module_key = 'communications' AND r.archived_at IS NULL
         AND (r.student_id IS NULL OR r.student_id = ANY($1::int[]))
         AND r.details->>'deliveryStatus' IN ('Sent', 'Queued')
       ORDER BY r.created_at DESC LIMIT 100`,
      [studentIds],
    ),
    pool.query(
      `SELECT student_id AS "studentId", SUM(amount_cents)::int AS "amountCents"
       FROM student_credits WHERE student_id = ANY($1::int[]) GROUP BY student_id`,
      [studentIds],
    ),
    pool.query(
      `SELECT transaction_id AS "transactionId", receipt_no AS "receiptNo",
              student_id AS "studentId", amount_cents AS "amountCents",
              applied_cents AS "appliedCents", received_at AS "receivedAt"
       FROM mpesa_receipts WHERE student_id = ANY($1::int[])
       UNION ALL
       SELECT p.reference AS "transactionId", 'RCP-' || p.id::text AS "receiptNo",
              s.id AS "studentId", p.amount_cents AS "amountCents",
              p.amount_cents AS "appliedCents", p.paid_on::timestamptz AS "receivedAt"
       FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN students s ON s.id = i.student_id
       WHERE s.id = ANY($1::int[]) AND p.reference NOT LIKE 'MPESA:%'
       ORDER BY "receivedAt" DESC LIMIT 100`,
      [studentIds],
    ),
    pool.query(
      `SELECT r.id, r.student_id AS "studentId", r.title, r.details, r.created_at AS "createdAt"
       FROM school_records r
       WHERE r.module_key = 'appointments' AND r.student_id = ANY($1::int[])
         AND r.details->>'recordType' = 'Appointment' AND r.archived_at IS NULL
       ORDER BY r.created_at DESC LIMIT 100`,
      [studentIds],
    ),
  ]);
  res.json({
    children: linked.rows,
    invoices: invoices.rows,
    attendance: attendance.rows,
    results: results.rows,
    announcements: announcements.rows,
    credits: credits.rows,
    receipts: receipts.rows,
    appointments: appointments.rows,
  });
}));

const parentAppointmentSchema = z.object({
  studentId: z.number().int().positive(),
  contactName: z.string().trim().min(1).max(120),
  date: z.string().date(),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  message: z.string().trim().max(1000).default(""),
});

app.post("/api/parent/appointments", requireAuth, allowRoles("parent"), asyncRoute(async (req, res) => {
  const parsed = parentAppointmentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a linked student, contact, and valid appointment date and time." });
    return;
  }
  const linked = await pool.query(
    "SELECT 1 FROM parent_students WHERE parent_user_id = $1 AND student_id = $2",
    [req.user!.id, parsed.data.studentId],
  );
  if (!linked.rowCount) {
    res.status(403).json({ error: "You can only book appointments for a linked student." });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `INSERT INTO school_records (module_key, title, status, student_id, details, created_by, updated_by)
       SELECT 'appointments', $1, 'open', s.id, $2::jsonb, $3, $3
       FROM students s WHERE s.id = $4
       RETURNING id`,
      [
        `Parent appointment request · ${parsed.data.date}`,
        JSON.stringify({
          contactName: parsed.data.contactName,
          recordType: "Appointment",
          date: parsed.data.date,
          time: parsed.data.time,
          triggerDays: "",
          status: "Scheduled",
          message: parsed.data.message,
        }),
        req.user!.id,
        parsed.data.studentId,
      ],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Student record was not found." });
      return;
    }
    await recordAudit(client, req, "parent.appointment.requested", "appointment", result.rows[0].id, {});
    await client.query("COMMIT");
    res.status(201).json({ appointmentId: result.rows[0].id });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.get("/api/audit-logs", requireAuth, allowRoles("admin"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT a.id, a.action, a.entity_type AS "entityType", a.entity_id AS "entityId",
            a.details, a.ip_address AS "ipAddress", a.user_agent AS "userAgent",
            a.created_at AS "createdAt",
            u.full_name AS "actorName"
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     ORDER BY a.created_at DESC, a.id DESC LIMIT 200`,
  );
  res.json({ auditLogs: result.rows });
}));

app.get("/api/modules", requireAuth, (req: AuthRequest, res: Response) => {
  res.json({ modules: SCHOOL_MODULES.filter((module) => canReadModule(req.user!.role, module)) });
});

app.get("/api/notifications", requireAuth, allowRoles("admin", "principal"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT n.id, n.recipient, n.channel, n.message, n.status,
            n.failure_reason AS "failureReason", n.created_at AS "createdAt",
            n.sent_at AS "sentAt", s.admission_no AS "admissionNo",
            s.first_name AS "firstName", s.last_name AS "lastName"
     FROM notification_queue n JOIN students s ON s.id = n.student_id
     ORDER BY n.created_at DESC LIMIT 500`,
  );
  res.json({ notifications: result.rows });
}));

app.post("/api/notifications/dispatch", requireAuth, allowRoles("admin"), asyncRoute(async (req, res) => {
  const parsed = z.object({ retryFailed: z.boolean().default(false) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Notification queue request is invalid." });
    return;
  }
  await queueScheduledFeeReminders();
  const result = await dispatchPendingSms(parsed.data.retryFailed);
  await pool.query(
    `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, ip_address, user_agent)
     VALUES ($1, 'notifications.dispatch.requested', 'notification_queue', 'pending', $2::jsonb, $3, $4)`,
    [req.user!.id, JSON.stringify({ sent: result.sent, failed: result.failed, pending: result.pending, configured: result.configured }), req.ip, req.get("user-agent")?.slice(0, 500) ?? ""],
  );
  res.json(result);
}));

app.get("/api/records", requireAuth, asyncRoute(async (req, res) => {
  const module = findModule(req.query.module);
  if (!module) {
    res.status(400).json({ error: "Choose a valid school module." });
    return;
  }
  if (!canReadModule(req.user!.role, module)) {
    res.status(403).json({ error: "You do not have permission to view this module." });
    return;
  }
  const result = await pool.query(
    `SELECT r.id, r.module_key AS "moduleKey", r.title, r.status, r.student_id AS "studentId",
            r.details, r.created_at AS "createdAt", r.updated_at AS "updatedAt",
            u.full_name AS "createdBy", s.admission_no AS "admissionNo",
            s.first_name AS "studentFirstName", s.last_name AS "studentLastName"
     FROM school_records r
     JOIN users u ON u.id = r.created_by
     LEFT JOIN students s ON s.id = r.student_id
     WHERE r.module_key = $1 AND r.archived_at IS NULL
     ORDER BY r.updated_at DESC, r.id DESC LIMIT 300`,
    [module.key],
  );
  res.json({
    records: result.rows.map((record) => ({
      ...record,
      title: loadModuleTitle(module.key, record.title),
      details: loadModuleDetails(module.key, record.details),
    })),
  });
}));

async function checkTimetableConflict(
  client: PoolClient,
  fields: Record<string, string | number | boolean>,
  exceptId?: string,
) {
  await client.query("SELECT pg_advisory_xact_lock(836521)");
  const conflict = await client.query(
    `SELECT id FROM school_records
     WHERE module_key = 'timetable' AND archived_at IS NULL
       AND details->>'day' = $1
       AND ($2::bigint IS NULL OR id <> $2::bigint)
       AND (details->>'className' = $3 OR details->>'teacher' = $4 OR details->>'room' = $5)
       AND details->>'startTime' < $7 AND details->>'endTime' > $6
     LIMIT 1`,
    [String(fields.day), exceptId ?? null, String(fields.className), String(fields.teacher), String(fields.room), String(fields.startTime), String(fields.endTime)],
  );
  return Boolean(conflict.rowCount);
}

async function checkLibraryAvailability(client: PoolClient, fields: Record<string, string | number | boolean>, exceptId?: string) {
  if (fields.recordType !== "Borrowed") return null;
  await client.query("SELECT pg_advisory_xact_lock(836522)");
  const inventory = await client.query(
    `SELECT COALESCE(SUM((details->>'copies')::int), 0)::int AS copies
     FROM school_records
     WHERE module_key = 'library' AND archived_at IS NULL
       AND details->>'recordType' = 'Catalogue'
       AND LOWER(TRIM(details->>'bookTitle')) = LOWER(TRIM($1))`,
    [String(fields.bookTitle)],
  );
  const copies = Number(inventory.rows[0].copies);
  if (!copies) return "Add this book to the catalogue before recording a loan.";
  const borrowed = await client.query(
    `SELECT COUNT(*)::int AS total FROM school_records
     WHERE module_key = 'library' AND archived_at IS NULL
       AND details->>'recordType' = 'Borrowed'
       AND LOWER(TRIM(details->>'bookTitle')) = LOWER(TRIM($1))
       AND COALESCE(details->>'returnedOn', '') = ''
       AND ($2::bigint IS NULL OR id <> $2::bigint)`,
    [String(fields.bookTitle), exceptId ?? null],
  );
  return Number(borrowed.rows[0].total) >= copies ? "No available copies remain for this book." : null;
}

app.post("/api/records", requireAuth, asyncRoute(async (req, res) => {
  const parsed = moduleRecordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "The school record is invalid." });
    return;
  }
  const module = findModule(parsed.data.moduleKey);
  if (!module) {
    res.status(400).json({ error: "Choose a valid school module." });
    return;
  }
  if (!canWriteModule(req.user!.role, module)) {
    res.status(403).json({ error: "You do not have permission to add records in this module." });
    return;
  }
  const fieldError = validateModuleFields(module, parsed.data.fields);
  const workflowError = validateCompletedWorkflow(module.key, parsed.data.status, parsed.data.fields);
  if (fieldError || workflowError) {
    res.status(400).json({ error: fieldError || workflowError });
    return;
  }
  const studentFieldId = parsed.data.fields.studentId === undefined ? undefined : Number(parsed.data.fields.studentId);
  const studentId = parsed.data.studentId ?? studentFieldId ?? null;
  const client = await pool.connect();
  let queuedSms = 0;
  try {
    await client.query("BEGIN");
    if (studentId !== null) {
      const studentResult = await client.query("SELECT id FROM students WHERE id = $1", [studentId]);
      if (!studentResult.rowCount) {
        await client.query("ROLLBACK");
        res.status(400).json({ error: "The selected student does not exist." });
        return;
      }
    }
    if (module.key === "timetable" && await checkTimetableConflict(client, parsed.data.fields)) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "This lesson overlaps an existing class, teacher, or room booking." });
      return;
    }
    if (module.key === "library") {
      const availabilityError = await checkLibraryAvailability(client, parsed.data.fields);
      if (availabilityError) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: availabilityError });
        return;
      }
    }
    const result = await client.query(
      `INSERT INTO school_records (module_key, title, status, student_id, details, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6)
       RETURNING id, module_key AS "moduleKey", title, status, student_id AS "studentId",
                 details, created_at AS "createdAt", updated_at AS "updatedAt"`,
      [module.key, storeModuleTitle(module.key, parsed.data.title), parsed.data.status, studentId, storeModuleDetails(module.key, parsed.data.fields), req.user!.id],
    );
    if (module.key === "communications") {
      queuedSms = await enqueueCommunicationSms(client, result.rows[0].id, studentId, parsed.data.fields);
    } else if (module.key === "health" && studentId && parsed.data.fields.guardianAlert !== "No alert") {
      const notice = await client.query(
        `INSERT INTO school_records (module_key, title, status, student_id, details, created_by, updated_by, dedupe_key)
         VALUES ('communications', 'Health office notification', 'completed', $1, $2::jsonb, $3, $3, $4)
         ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
        [
          studentId,
          JSON.stringify({
            audience: "Parent / guardian",
            channel: parsed.data.fields.guardianAlert === "SMS alert" ? "SMS" : "In-app",
            sendOn: new Date().toISOString().slice(0, 10),
            deliveryStatus: parsed.data.fields.guardianAlert === "SMS alert" ? "Queued" : "Sent",
            message: "Please contact the school health office regarding your child.",
          }),
          req.user!.id,
          `health-alert:${result.rows[0].id}`,
        ],
      );
      if (notice.rowCount && parsed.data.fields.guardianAlert === "SMS alert") {
        const guardian = await client.query("SELECT guardian_phone FROM students WHERE id = $1", [studentId]);
        if (guardian.rows[0]?.guardian_phone) {
          const queued = await client.query(
            `INSERT INTO notification_queue (student_id, school_record_id, recipient, channel, message, dedupe_key)
             VALUES ($1, $2, $3, 'sms', $4, $5)
             ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
            [studentId, notice.rows[0].id, guardian.rows[0].guardian_phone, "Please contact the school health office regarding your child.", `health-sms:${result.rows[0].id}`],
          );
          queuedSms = queued.rowCount || 0;
        }
      }
    }
    await recordAudit(client, req, `record.${module.key}.created`, module.key, result.rows[0].id, {});
    await client.query("COMMIT");
    res.status(201).json({ record: result.rows[0], queuedSms });
    if (queuedSms) void dispatchPendingSms().catch((error: unknown) => console.error("Could not process queued SMS notifications:", error));
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.put("/api/records/:id", requireAuth, asyncRoute(async (req, res) => {
  const recordId = z.coerce.number().int().positive().safeParse(req.params.id);
  const parsed = moduleRecordSchema.safeParse(req.body);
  if (!recordId.success || !parsed.success) {
    res.status(400).json({ error: "The school record is invalid." });
    return;
  }
  const module = findModule(parsed.data.moduleKey);
  if (!module || !canWriteModule(req.user!.role, module)) {
    res.status(403).json({ error: "You do not have permission to update this module." });
    return;
  }
  const fieldError = validateModuleFields(module, parsed.data.fields);
  const workflowError = validateCompletedWorkflow(module.key, parsed.data.status, parsed.data.fields);
  if (fieldError || workflowError) {
    res.status(400).json({ error: fieldError || workflowError });
    return;
  }
  const studentFieldId = parsed.data.fields.studentId === undefined ? undefined : Number(parsed.data.fields.studentId);
  const studentId = parsed.data.studentId ?? studentFieldId ?? null;
  const client = await pool.connect();
  let queuedSms = 0;
  try {
    await client.query("BEGIN");
    const current = await client.query(
      "SELECT module_key FROM school_records WHERE id = $1 AND archived_at IS NULL FOR UPDATE",
      [recordId.data],
    );
    if (!current.rowCount || current.rows[0].module_key !== module.key) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "School record was not found." });
      return;
    }
    if (studentId !== null) {
      const studentResult = await client.query("SELECT id FROM students WHERE id = $1", [studentId]);
      if (!studentResult.rowCount) {
        await client.query("ROLLBACK");
        res.status(400).json({ error: "The selected student does not exist." });
        return;
      }
    }
    if (module.key === "timetable" && await checkTimetableConflict(client, parsed.data.fields, String(recordId.data))) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "This lesson overlaps an existing class, teacher, or room booking." });
      return;
    }
    if (module.key === "library") {
      const availabilityError = await checkLibraryAvailability(client, parsed.data.fields, String(recordId.data));
      if (availabilityError) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: availabilityError });
        return;
      }
    }
    const result = await client.query(
      `UPDATE school_records
       SET title = $2, status = $3, student_id = $4, details = $5::jsonb,
           updated_by = $6, updated_at = NOW()
       WHERE id = $1
       RETURNING id, module_key AS "moduleKey", title, status, student_id AS "studentId",
                 details, created_at AS "createdAt", updated_at AS "updatedAt"`,
      [recordId.data, storeModuleTitle(module.key, parsed.data.title), parsed.data.status, studentId, storeModuleDetails(module.key, parsed.data.fields), req.user!.id],
    );
    if (module.key === "communications") queuedSms = await enqueueCommunicationSms(client, recordId.data, studentId, parsed.data.fields);
    await recordAudit(client, req, `record.${module.key}.updated`, module.key, recordId.data, {});
    await client.query("COMMIT");
    res.json({ record: result.rows[0], queuedSms });
    if (queuedSms) void dispatchPendingSms().catch((error: unknown) => console.error("Could not process queued SMS notifications:", error));
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.delete("/api/records/:id", requireAuth, asyncRoute(async (req, res) => {
  const recordId = z.coerce.number().int().positive().safeParse(req.params.id);
  if (!recordId.success) {
    res.status(400).json({ error: "School record ID is invalid." });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const current = await client.query(
      "SELECT module_key FROM school_records WHERE id = $1 AND archived_at IS NULL FOR UPDATE",
      [recordId.data],
    );
    const module = current.rowCount ? findModule(current.rows[0].module_key) : undefined;
    if (!module) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "School record was not found." });
      return;
    }
    if (!canWriteModule(req.user!.role, module)) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "You do not have permission to archive this record." });
      return;
    }
    await client.query("UPDATE school_records SET archived_at = NOW(), updated_by = $2, updated_at = NOW() WHERE id = $1", [recordId.data, req.user!.id]);
    await recordAudit(client, req, `record.${module.key}.archived`, module.key, recordId.data, {});
    await client.query("COMMIT");
    res.json({ archived: true });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

const reportPermissions: Record<string, Role[]> = {
  students: ["admin", "principal", "teacher"],
  fees: ["admin", "principal", "finance"],
  attendance: ["admin", "principal", "teacher"],
  assessments: ["admin", "principal", "teacher"],
  staff: ["admin", "principal"],
  inventory: ["admin", "principal", "finance"],
  nemis: ["admin", "principal"],
};

function csvCell(value: unknown) {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

app.get("/api/reports/export", requireAuth, asyncRoute(async (req, res) => {
  const reportType = String(req.query.type ?? "");
  const allowedRoles = reportPermissions[reportType];
  if (!allowedRoles) {
    res.status(400).json({ error: "Choose a supported report type." });
    return;
  }
  if (!allowedRoles.includes(req.user!.role)) {
    res.status(403).json({ error: "You do not have permission to export this report." });
    return;
  }
  const from = req.query.from === undefined ? undefined : z.string().date().safeParse(req.query.from);
  const to = req.query.to === undefined ? undefined : z.string().date().safeParse(req.query.to);
  if ((from && !from.success) || (to && !to.success) || (from?.success && to?.success && from.data > to.data)) {
    res.status(400).json({ error: "Report date range is invalid." });
    return;
  }
  const fromDate = from?.success ? from.data : "1900-01-01";
  const toDate = to?.success ? to.data : "2999-12-31";
  let headers: string[];
  let rows: unknown[][];
  if (reportType === "students" || reportType === "nemis") {
    headers = ["Admission number", "First name", "Last name", "Grade", "Class / stream", "Guardian", "Guardian phone", "Guardian email", "Enrolled on"];
    const result = await pool.query(
      `SELECT admission_no, first_name, last_name, grade, class_name, guardian_name,
              guardian_phone, guardian_email, enrolled_on
       FROM students WHERE enrolled_on BETWEEN $1 AND $2
       ORDER BY grade, class_name, last_name LIMIT 10000`,
      [fromDate, toDate],
    );
    rows = result.rows.map((row) => [row.admission_no, row.first_name, row.last_name, row.grade, row.class_name, row.guardian_name, row.guardian_phone, row.guardian_email, row.enrolled_on]);
  } else if (reportType === "fees") {
    headers = ["Admission number", "Student", "Description", "Due date", "Amount cents", "Paid cents", "Balance cents"];
    const result = await pool.query(
      `SELECT s.admission_no, s.first_name || ' ' || s.last_name AS student, i.description, i.due_date,
              i.amount_cents, COALESCE(SUM(p.amount_cents), 0)::int AS paid_cents
       FROM invoices i JOIN students s ON s.id = i.student_id
       LEFT JOIN payments p ON p.invoice_id = i.id
       WHERE i.due_date BETWEEN $1 AND $2
       GROUP BY i.id, s.id ORDER BY i.due_date DESC LIMIT 10000`,
      [fromDate, toDate],
    );
    rows = result.rows.map((row) => [row.admission_no, row.student, row.description, row.due_date, row.amount_cents, row.paid_cents, Math.max(Number(row.amount_cents) - Number(row.paid_cents), 0)]);
  } else if (reportType === "attendance") {
    headers = ["Date", "Admission number", "Student", "Grade", "Class / stream", "Status"];
    const result = await pool.query(
      `SELECT a.attendance_date, s.admission_no, s.first_name || ' ' || s.last_name AS student,
              s.grade, s.class_name, a.status
       FROM attendance a JOIN students s ON s.id = a.student_id
       WHERE a.attendance_date BETWEEN $1 AND $2
       ORDER BY a.attendance_date DESC, s.class_name LIMIT 10000`,
      [fromDate, toDate],
    );
    rows = result.rows.map((row) => [row.attendance_date, row.admission_no, row.student, row.grade, row.class_name, row.status]);
  } else if (reportType === "assessments") {
    headers = ["Admission number", "Student", "Title", "Subject", "Assessment", "Term", "Score", "CBC level", "Feedback"];
    const result = await pool.query(
      `SELECT s.admission_no, s.first_name || ' ' || s.last_name AS student, r.title,
              r.details->>'subject' AS subject, r.details->>'assessment' AS assessment,
              r.details->>'term' AS term, r.details->>'score' AS score,
              r.details->>'cbcLevel' AS cbc_level, r.details->>'feedback' AS feedback
       FROM school_records r JOIN students s ON s.id = r.student_id
       WHERE r.module_key = 'assessments' AND r.archived_at IS NULL
         AND r.created_at::date BETWEEN $1 AND $2
       ORDER BY r.created_at DESC LIMIT 10000`,
      [fromDate, toDate],
    );
    rows = result.rows.map((row) => [row.admission_no, row.student, row.title, row.subject, row.assessment, row.term, row.score, row.cbc_level, row.feedback]);
  } else if (reportType === "staff") {
    headers = ["Name", "Email", "Phone", "Job title", "Department", "Subjects", "Assigned classes", "Status"];
    const result = await pool.query(
      `SELECT details FROM school_records
       WHERE module_key = 'staff' AND archived_at IS NULL
       ORDER BY created_at DESC LIMIT 10000`,
    );
    rows = result.rows.map(({ details }) => {
      const fields = details as Record<string, string>;
      return [fields.fullName, fields.email, fields.phone, fields.jobTitle, fields.department, fields.subjects, fields.assignedClasses, fields.employmentStatus];
    });
  } else {
    headers = ["Module", "Title", "Status", "Created", "Details"];
    const result = await pool.query(
      `SELECT module_key, title, status, created_at, details
       FROM school_records
       WHERE module_key IN ('procurement', 'assets', 'library') AND archived_at IS NULL
         AND created_at::date BETWEEN $1 AND $2
       ORDER BY created_at DESC LIMIT 10000`,
      [fromDate, toDate],
    );
    rows = result.rows.map((row) => [row.module_key, row.title, row.status, row.created_at, JSON.stringify(row.details)]);
  }
  const csv = [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${reportType}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`\uFEFF${csv}`);
}));

app.get("/api/summary", requireAuth, allowRoles("admin", "principal", "teacher", "finance"), asyncRoute(async (_req, res) => {
  const [students, attendance, fees, credits, performance] = await Promise.all([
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
    pool.query("SELECT COALESCE(SUM(amount_cents), 0)::bigint AS total FROM student_credits"),
    pool.query(
      `SELECT COUNT(NULLIF(details->>'score', ''))::int AS count,
              COALESCE(AVG(NULLIF(details->>'score', '')::numeric), 0)::float8 AS average
       FROM school_records WHERE module_key = 'assessments' AND archived_at IS NULL`,
    ),
  ]);
  res.json({
    students: students.rows[0].total,
    presentToday: attendance.rows[0].present,
    absentToday: attendance.rows[0].absent,
    outstandingCents: Math.max(Number(fees.rows[0].outstanding) - Number(credits.rows[0].total), 0),
    averageAssessmentScore: Number(performance.rows[0].average),
    assessmentCount: Number(performance.rows[0].count),
  });
}));

app.get("/api/students", requireAuth, allowRoles("admin", "principal", "teacher"), asyncRoute(async (req, res) => {
  const search = String(req.query.search ?? "").trim().slice(0, 100);
  const result = await pool.query(
    `SELECT id, admission_no AS "admissionNo", first_name AS "firstName",
            last_name AS "lastName", grade, class_name AS "className",
            guardian_name AS "guardianName", guardian_phone AS "guardianPhone",
            guardian_email AS "guardianEmail",
            enrolled_on AS "enrolledOn"
     FROM students
     WHERE ($1 = '' OR admission_no ILIKE '%' || $1 || '%' OR first_name ILIKE '%' || $1 || '%'
            OR last_name ILIKE '%' || $1 || '%' OR class_name ILIKE '%' || $1 || '%')
     ORDER BY last_name, first_name LIMIT 200`,
    [search],
  );
  res.json({ students: result.rows });
}));

app.get("/api/student-options", requireAuth, allowRoles("admin", "principal", "teacher", "finance"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT id, admission_no AS "admissionNo", first_name AS "firstName",
            last_name AS "lastName", grade, class_name AS "className"
     FROM students ORDER BY admission_no LIMIT 1000`,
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
  guardianEmail: z.union([z.string().email().max(254), z.literal("")]).default(""),
});

app.post("/api/students", requireAuth, allowRoles("admin", "principal"), asyncRoute(async (req, res) => {
  const parsed = studentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Complete all required student details." });
    return;
  }
  const value = parsed.data;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `INSERT INTO students (admission_no, first_name, last_name, grade, class_name, guardian_name, guardian_phone, guardian_email)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, admission_no AS "admissionNo", first_name AS "firstName",
                 last_name AS "lastName", grade, class_name AS "className",
                 guardian_name AS "guardianName", guardian_phone AS "guardianPhone",
                 guardian_email AS "guardianEmail",
                 enrolled_on AS "enrolledOn"`,
      [value.admissionNo, value.firstName, value.lastName, value.grade, value.className, value.guardianName, value.guardianPhone, value.guardianEmail],
    );
    await recordAudit(client, req, "student.created", "student", result.rows[0].id, {
      admissionNo: value.admissionNo,
    });
    await client.query("COMMIT");
    res.status(201).json({ student: result.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      res.status(409).json({ error: "That admission number is already in use." });
      return;
    }
    throw error;
  } finally {
    client.release();
  }
}));

app.post("/api/admissions/:id/enroll", requireAuth, allowRoles("admin", "principal"), asyncRoute(async (req, res) => {
  const recordId = z.coerce.number().int().positive().safeParse(req.params.id);
  if (!recordId.success) {
    res.status(400).json({ error: "Admission record ID is invalid." });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const admission = await client.query(
      `SELECT details FROM school_records
       WHERE id = $1 AND module_key = 'admissions' AND archived_at IS NULL
       FOR UPDATE`,
      [recordId.data],
    );
    if (!admission.rowCount) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Admission record was not found." });
      return;
    }
    const fields = admission.rows[0].details as Record<string, string>;
    if (fields.stage !== "Offer made") {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Only applicants with an offer can be enrolled. Update the admission stage first." });
      return;
    }
    const candidate = z.object({
      admissionNo: z.string().trim().min(1).max(30),
      firstName: z.string().trim().min(1).max(80),
      lastName: z.string().trim().min(1).max(80),
      grade: z.string().trim().min(1).max(40),
      className: z.string().trim().min(1).max(40),
      guardianName: z.string().trim().min(1).max(120),
      guardianPhone: z.string().trim().max(30),
      guardianEmail: z.union([z.string().email().max(254), z.literal("")]),
    }).safeParse({
      admissionNo: req.body?.admissionNo ?? fields.admissionNo,
      firstName: req.body?.firstName ?? fields.studentFirstName,
      lastName: req.body?.lastName ?? fields.studentLastName,
      grade: req.body?.grade ?? fields.grade,
      className: req.body?.className ?? fields.className,
      guardianName: req.body?.guardianName ?? fields.guardianName,
      guardianPhone: req.body?.guardianPhone ?? fields.guardianPhone ?? "",
      guardianEmail: req.body?.guardianEmail ?? fields.guardianEmail ?? "",
    });
    if (!candidate.success) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: "Add the applicant's admission number, names, class, and guardian details before enrolling." });
      return;
    }
    const studentResult = await client.query(
      `INSERT INTO students (admission_no, first_name, last_name, grade, class_name, guardian_name, guardian_phone, guardian_email)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, admission_no AS "admissionNo", first_name AS "firstName", last_name AS "lastName",
                 grade, class_name AS "className"`,
      [candidate.data.admissionNo, candidate.data.firstName, candidate.data.lastName, candidate.data.grade, candidate.data.className, candidate.data.guardianName, candidate.data.guardianPhone, candidate.data.guardianEmail],
    );
    await client.query(
      `UPDATE school_records
       SET student_id = $2, details = jsonb_set(details, '{stage}', '"Enrolled"'::jsonb),
           updated_by = $3, updated_at = NOW()
       WHERE id = $1`,
      [recordId.data, studentResult.rows[0].id, req.user!.id],
    );
    await recordAudit(client, req, "admission.enrolled", "student", studentResult.rows[0].id, {
      admissionNo: candidate.data.admissionNo,
    });
    await client.query("COMMIT");
    res.status(201).json({ student: studentResult.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK");
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      res.status(409).json({ error: "That admission number is already in use." });
      return;
    }
    throw error;
  } finally {
    client.release();
  }
}));

const rolloverSchema = z.object({
  academicYear: z.string().trim().min(1).max(40),
  grade: z.string().trim().min(1).max(40),
  className: z.string().trim().min(1).max(40),
  studentIds: z.array(z.number().int().positive()).min(1).max(300),
});

app.post("/api/rollover", requireAuth, allowRoles("admin", "principal"), asyncRoute(async (req, res) => {
  const parsed = rolloverSchema.safeParse(req.body);
  if (!parsed.success || new Set(parsed.data?.studentIds).size !== parsed.data?.studentIds.length) {
    res.status(400).json({ error: "Choose students and enter the new grade, class, and academic year." });
    return;
  }
  const value = parsed.data;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const selected = await client.query("SELECT id FROM students WHERE id = ANY($1::int[]) FOR UPDATE", [value.studentIds]);
    if (selected.rowCount !== value.studentIds.length) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: "One or more selected students no longer exist." });
      return;
    }
    const existing = await client.query(
      "SELECT details->>'studentId' AS student_id FROM school_records WHERE module_key = 'clearance' AND dedupe_key = ANY($1::text[])",
      [value.studentIds.map((id) => `rollover:${id}:${value.academicYear}`)],
    );
    if (existing.rowCount) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "One or more students have already been promoted for this academic year." });
      return;
    }
    for (const studentId of value.studentIds) {
      await client.query("UPDATE students SET grade = $2, class_name = $3 WHERE id = $1", [studentId, value.grade, value.className]);
      await client.query(
        `INSERT INTO school_records (module_key, title, status, student_id, details, created_by, updated_by, dedupe_key)
         VALUES ('clearance', $1, 'completed', $2, $3::jsonb, $4, $4, $5)`,
        [
          `Promoted to ${value.grade} · ${value.className}`,
          studentId,
          JSON.stringify({ recordType: "Promotion", academicYear: value.academicYear, nextClass: `${value.grade} · ${value.className}` }),
          req.user!.id,
          `rollover:${studentId}:${value.academicYear}`,
        ],
      );
    }
    await recordAudit(client, req, "students.rollover.completed", "academic_year", value.academicYear, {
      students: value.studentIds.length,
    });
    await client.query("COMMIT");
    res.json({ promoted: value.studentIds.length, academicYear: value.academicYear });
  } catch (error) {
    await client.query("ROLLBACK");
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      res.status(409).json({ error: "A student has already been promoted for this academic year." });
      return;
    }
    throw error;
  } finally {
    client.release();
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
      if (record.status === "absent") {
        const studentRecord = await client.query(
          "SELECT first_name, last_name, guardian_phone FROM students WHERE id = $1",
          [record.studentId],
        );
        if (studentRecord.rowCount) {
          const studentName = `${studentRecord.rows[0].first_name} ${studentRecord.rows[0].last_name}`;
          const message = `${studentName} was marked absent on ${parsed.data.date}. Please contact the school if this is unexpected.`;
          await client.query(
            `INSERT INTO school_records (module_key, title, status, student_id, details, created_by, updated_by, dedupe_key)
             VALUES ('communications', $1, 'completed', $2, $3::jsonb, $4, $4, $5)
             ON CONFLICT (dedupe_key) DO NOTHING`,
            [
              `Attendance alert for ${studentName}`,
              record.studentId,
              JSON.stringify({ audience: "Parent / guardian", channel: "In-app", sendOn: parsed.data.date, deliveryStatus: "Sent", message }),
              req.user!.id,
              `attendance-alert:${record.studentId}:${parsed.data.date}`,
            ],
          );
          if (studentRecord.rows[0].guardian_phone) {
            await client.query(
              `INSERT INTO notification_queue (student_id, recipient, channel, message, dedupe_key)
               VALUES ($1, $2, 'sms', $3, $4)
               ON CONFLICT (dedupe_key) DO NOTHING`,
              [
                record.studentId,
                studentRecord.rows[0].guardian_phone,
                message,
                `attendance-sms:${record.studentId}:${parsed.data.date}`,
              ],
            );
          }
        }
      }
    }
    await recordAudit(client, req, "attendance.saved", "attendance", parsed.data.date, {
      records: parsed.data.records.length,
    });
    await client.query("COMMIT");
    res.json({ saved: parsed.data.records.length });
    void dispatchPendingSms().catch((error: unknown) => console.error("Could not process attendance SMS notifications:", error));
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.get("/api/invoices", requireAuth, allowRoles("admin", "principal", "finance"), asyncRoute(async (_req, res) => {
  const [result, credits] = await Promise.all([pool.query(
    `SELECT i.id, i.description, i.amount_cents AS "amountCents", i.due_date AS "dueDate",
            s.admission_no AS "admissionNo", s.first_name AS "firstName", s.last_name AS "lastName",
            COALESCE(SUM(p.amount_cents), 0)::int AS "paidCents"
     FROM invoices i JOIN students s ON s.id = i.student_id
     LEFT JOIN payments p ON p.invoice_id = i.id
     GROUP BY i.id, s.id ORDER BY i.due_date DESC, i.id DESC LIMIT 300`,
  ), pool.query(
    `SELECT c.student_id AS "studentId", s.admission_no AS "admissionNo",
            s.first_name AS "firstName", s.last_name AS "lastName",
            SUM(c.amount_cents)::int AS "amountCents"
     FROM student_credits c JOIN students s ON s.id = c.student_id
     GROUP BY c.student_id, s.id ORDER BY s.last_name, s.first_name`,
  )]);
  res.json({ invoices: result.rows, studentCredits: credits.rows });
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
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `INSERT INTO invoices (student_id, description, amount_cents, due_date)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [studentId, description, amountCents, dueDate],
    );
    await recordAudit(client, req, "invoice.created", "invoice", result.rows[0].id, {
      amountCents,
      dueDate,
    });
    await client.query("COMMIT");
    res.status(201).json({ id: result.rows[0].id });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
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
    const payment = await client.query(
      "INSERT INTO payments (invoice_id, amount_cents, reference, received_by) VALUES ($1, $2, $3, $4) RETURNING id",
      [invoiceId, parsed.data.amountCents, parsed.data.reference, req.user!.id],
    );
    const receiptNo = `RCP-${payment.rows[0].id}`;
    await recordAudit(client, req, "payment.recorded", "invoice", invoiceId, {
      amountCents: parsed.data.amountCents,
      receiptNo,
    });
    await client.query("COMMIT");
    res.status(201).json({ remainingCents: remaining - parsed.data.amountCents, receiptNo });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

const mpesaCallbackSchema = z.object({
  TransID: z.string().trim().min(6).max(30).regex(/^[A-Za-z0-9]+$/),
  TransAmount: z.union([z.string().max(20), z.number().finite()]),
  BillRefNumber: z.string().trim().min(1).max(30),
  BusinessShortCode: z.union([z.string().max(30), z.number().int()]).optional(),
});

app.post("/api/integrations/mpesa/confirmation/:token", asyncRoute(async (req, res) => {
  const configuredToken = process.env.MPESA_CALLBACK_TOKEN;
  const supplied = Buffer.from(String(req.params.token));
  const expected = Buffer.from(configuredToken || "");
  if (!configuredToken || configuredToken.length < 32 || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    res.status(404).json({ error: "Callback endpoint is not available." });
    return;
  }
  const parsed = mpesaCallbackSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ResultCode: 1, ResultDesc: "Invalid payment callback." });
    return;
  }
  const callback = parsed.data;
  const expectedShortCode = process.env.MPESA_SHORTCODE;
  if (expectedShortCode && String(callback.BusinessShortCode ?? "") !== expectedShortCode) {
    res.status(400).json({ ResultCode: 1, ResultDesc: "Unexpected business shortcode." });
    return;
  }
  const amountCents = Math.round(Number(callback.TransAmount) * 100);
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > 100_000_000) {
    res.status(400).json({ ResultCode: 1, ResultDesc: "Invalid transaction amount." });
    return;
  }
  const admissionNo = callback.BillRefNumber.trim().toUpperCase();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const studentResult = await client.query(
      "SELECT id, admission_no FROM students WHERE UPPER(admission_no) = $1 FOR UPDATE",
      [admissionNo],
    );
    if (!studentResult.rowCount) {
      await client.query("ROLLBACK");
      res.status(400).json({ ResultCode: 1, ResultDesc: "Student admission number was not found." });
      return;
    }
    const studentId = studentResult.rows[0].id as number;
    const duplicate = await client.query("SELECT receipt_no FROM mpesa_receipts WHERE transaction_id = $1", [callback.TransID]);
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      res.json({ ResultCode: 0, ResultDesc: "Transaction already reconciled.", ReceiptNo: duplicate.rows[0].receipt_no });
      return;
    }
    const financeUser = await client.query("SELECT id FROM users WHERE role IN ('admin', 'finance') ORDER BY id LIMIT 1");
    if (!financeUser.rowCount) throw new Error("No finance account is available for payment reconciliation.");
    const receivedBy = financeUser.rows[0].id as number;
    const openInvoices = await client.query(
      `SELECT i.id, i.amount_cents
       FROM invoices i WHERE i.student_id = $1
       ORDER BY i.due_date, i.id FOR UPDATE`,
      [studentId],
    );
    let remainingCents = amountCents;
    for (const invoice of openInvoices.rows) {
      if (remainingCents === 0) break;
      const paid = await client.query("SELECT COALESCE(SUM(amount_cents), 0)::int AS total FROM payments WHERE invoice_id = $1", [invoice.id]);
      const balance = Math.max(Number(invoice.amount_cents) - Number(paid.rows[0].total), 0);
      if (balance === 0) continue;
      const appliedCents = Math.min(balance, remainingCents);
      await client.query(
        `INSERT INTO payments (invoice_id, amount_cents, reference, received_by)
         VALUES ($1, $2, $3, $4)`,
        [invoice.id, appliedCents, `MPESA:${callback.TransID}`, receivedBy],
      );
      remainingCents -= appliedCents;
    }
    const appliedCents = amountCents - remainingCents;
    const receiptNo = `MPS-${callback.TransID.toUpperCase()}`;
    if (remainingCents > 0) {
      await client.query(
        `INSERT INTO student_credits (student_id, amount_cents, reference, received_by)
         VALUES ($1, $2, $3, $4)`,
        [studentId, remainingCents, `MPESA:${callback.TransID}:CREDIT`, receivedBy],
      );
    }
    await client.query(
      `INSERT INTO mpesa_receipts (transaction_id, student_id, admission_no, amount_cents, applied_cents, receipt_no)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [callback.TransID, studentId, studentResult.rows[0].admission_no, amountCents, appliedCents, receiptNo],
    );
    await client.query(
      `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, ip_address, user_agent)
       VALUES ($1, 'mpesa.payment.reconciled', 'student', $2, $3::jsonb, $4, 'M-Pesa callback')`,
      [receivedBy, studentId, JSON.stringify({ amountCents, appliedCents, receiptNo }), req.ip],
    );
    await client.query("COMMIT");
    res.json({ ResultCode: 0, ResultDesc: "Accepted.", ReceiptNo: receiptNo, AppliedCents: appliedCents, CreditCents: remainingCents });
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
const smsQueueTimer = setInterval(() => {
  void dispatchPendingSms().catch((error: unknown) => console.error("SMS queue processing failed:", error));
}, 60_000);
smsQueueTimer.unref();
const feeReminderTimer = setInterval(() => {
  void queueScheduledFeeReminders()
    .then(() => dispatchPendingSms())
    .catch((error: unknown) => console.error("Scheduled fee reminders failed:", error));
}, 24 * 60 * 60 * 1000);
feeReminderTimer.unref();
void queueScheduledFeeReminders()
  .then(() => dispatchPendingSms())
  .catch((error: unknown) => console.error("Initial fee reminder processing failed:", error));
