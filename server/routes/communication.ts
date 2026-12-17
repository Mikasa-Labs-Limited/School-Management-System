import { Router } from "express";
import { z } from "zod";
import { asyncRoute, schoolName } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";
import { normalizePhone, sendSms, smsConfigured } from "../sms.js";

export const communicationRouter = Router();

communicationRouter.get("/announcements", allow("communication", "read"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT a.id, a.title, a.body, a.audience, a.class_id AS "classId", c.name AS "className",
            u.full_name AS "createdBy", a.created_at AS "createdAt"
     FROM announcements a LEFT JOIN classes c ON c.id = a.class_id LEFT JOIN users u ON u.id = a.created_by
     ORDER BY a.created_at DESC LIMIT 100`,
  );
  res.json({ announcements: result.rows });
}));

const announcementSchema = z.object({
  title: z.string().trim().min(1).max(150),
  body: z.string().trim().min(1).max(2000),
  audience: z.enum(["all", "parents", "staff"]).default("all"),
  classId: z.number().int().positive().nullable().optional(),
  notifyParents: z.boolean().default(true),
});

communicationRouter.post("/announcements", allow("communication", "write"), asyncRoute(async (req, res) => {
  if (req.user!.role === "finance") { res.status(403).json({ error: "Finance can send fee reminders but not announcements." }); return; }
  const parsed = announcementSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a title and a message." }); return; }
  const v = parsed.data;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const created = await client.query(
      "INSERT INTO announcements (title, body, audience, class_id, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [v.title, v.body, v.audience, v.classId ?? null, req.user!.id],
    );
    let notified = 0;
    if (v.notifyParents && v.audience !== "staff") {
      const result = await client.query(
        `INSERT INTO notifications (user_id, title, body)
         SELECT DISTINCT ps.user_id, $1, $2
         FROM parent_students ps JOIN students s ON s.id = ps.student_id JOIN users u ON u.id = ps.user_id
         WHERE u.active AND s.status = 'active' AND ($3::int IS NULL OR s.class_id = $3)`,
        [v.title, v.body, v.classId ?? null],
      );
      notified = result.rowCount ?? 0;
    }
    await client.query("COMMIT");
    res.status(201).json({ id: created.rows[0].id, notified });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

const sendSchema = z.object({
  audience: z.enum(["all", "class", "arrears", "absent_today"]),
  classId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().min(1).max(150),
  body: z.string().trim().min(1).max(600),
  sms: z.boolean().default(true),
  inApp: z.boolean().default(true),
});

const money = (cents: number) => new Intl.NumberFormat("en", { style: "currency", currency: process.env.CURRENCY || "KES", maximumFractionDigits: 0 }).format(cents / 100);
const fill = (template: string, vars: Record<string, string>) => template.replace(/\{(\w+)\}/g, (m, key: string) => vars[key] ?? m);

/**
 * Sends one message per student's guardian. Placeholders: {student} {guardian} {balance} {school}.
 * Finance may only use the "arrears" audience (fee reminders).
 */
communicationRouter.post("/send", allow("communication", "write"), asyncRoute(async (req, res) => {
  const parsed = sendSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Choose who to message and write the message." }); return; }
  const v = parsed.data;
  if (req.user!.role === "finance" && v.audience !== "arrears") {
    res.status(403).json({ error: "Finance can only send fee reminders to families with arrears." });
    return;
  }
  if (v.audience === "class" && !v.classId) { res.status(400).json({ error: "Choose a class." }); return; }
  if (!v.sms && !v.inApp) { res.status(400).json({ error: "Choose SMS, in-app, or both." }); return; }

  const recipients = await pool.query(
    `WITH inv AS (
       SELECT i.student_id, i.amount_cents, i.due_date, COALESCE(p.total, 0) AS paid
       FROM invoices i LEFT JOIN (SELECT invoice_id, SUM(amount_cents) AS total FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
     ), bal AS (
       SELECT student_id,
              SUM(GREATEST(amount_cents - paid, 0))::float8 AS balance,
              SUM(CASE WHEN due_date < CURRENT_DATE THEN GREATEST(amount_cents - paid, 0) ELSE 0 END)::float8 AS arrears
       FROM inv GROUP BY student_id)
     SELECT s.id, s.first_name || ' ' || s.last_name AS student, s.guardian_name AS guardian, s.guardian_phone AS phone,
            COALESCE(b.balance, 0) AS balance, COALESCE(b.arrears, 0) AS arrears,
            COALESCE((SELECT array_agg(ps.user_id) FROM parent_students ps JOIN users u ON u.id = ps.user_id
                      WHERE ps.student_id = s.id AND u.active), '{}') AS "parentUserIds"
     FROM students s LEFT JOIN bal b ON b.student_id = s.id
     WHERE s.status = 'active'
       AND (($1 = 'all')
         OR ($1 = 'class' AND s.class_id = $2)
         OR ($1 = 'arrears' AND COALESCE(b.arrears, 0) > 0)
         OR ($1 = 'absent_today' AND EXISTS (SELECT 1 FROM attendance a WHERE a.student_id = s.id AND a.attendance_date = CURRENT_DATE AND a.status = 'absent')))
     ORDER BY s.id LIMIT 500`,
    [v.audience, v.classId ?? null],
  );

  let sms = { sent: 0, queued: 0, failed: 0, skipped: 0 };
  let inApp = 0;
  const seenPhones = new Set<string>();
  const notifyRows: { userId: number; body: string }[] = [];
  const smsJobs: { studentId: number; phone: string; body: string }[] = [];

  for (const r of recipients.rows) {
    const vars = { student: r.student, guardian: r.guardian, balance: money(r.balance), school: schoolName() };
    const body = fill(v.body, vars);
    if (v.sms) {
      const phone = normalizePhone(r.phone ?? "");
      if (!phone) sms.skipped += 1;
      else if (v.audience !== "arrears" && seenPhones.has(`${phone}|${body}`)) sms.skipped += 1;
      else { seenPhones.add(`${phone}|${body}`); smsJobs.push({ studentId: r.id, phone, body }); }
    }
    if (v.inApp) for (const userId of r.parentUserIds as number[]) notifyRows.push({ userId, body });
  }

  for (let i = 0; i < smsJobs.length; i += 10) {
    await Promise.all(smsJobs.slice(i, i + 10).map(async (job) => {
      const outcome = await sendSms(job.phone, job.body);
      sms[outcome.status] += 1;
      await pool.query(
        "INSERT INTO sms_log (student_id, phone, body, status, provider_response, sent_by) VALUES ($1,$2,$3,$4,$5,$6)",
        [job.studentId, job.phone, job.body, outcome.status, outcome.response, req.user!.id],
      );
    }));
  }
  for (const n of notifyRows) {
    await pool.query("INSERT INTO notifications (user_id, title, body) VALUES ($1,$2,$3)", [n.userId, v.title, n.body]);
    inApp += 1;
  }
  res.json({ recipients: recipients.rowCount ?? 0, sms, inApp, gatewayConfigured: smsConfigured() });
}));

communicationRouter.get("/sms-log", allow("communication", "read"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT l.id, l.phone, l.body, l.status, l.provider_response AS "providerResponse", l.created_at AS "createdAt",
            s.first_name AS "firstName", s.last_name AS "lastName"
     FROM sms_log l LEFT JOIN students s ON s.id = l.student_id ORDER BY l.created_at DESC, l.id DESC LIMIT 200`,
  );
  res.json({ messages: result.rows, gatewayConfigured: smsConfigured() });
}));
