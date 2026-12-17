import { Router } from "express";
import { asyncRoute, intParam, type AuthRequest } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";
import { buildReportCard } from "../reportcard.js";

export const portalRouter = Router();
portalRouter.use(allow("portal", "read"));

async function owns(req: AuthRequest, studentId: number) {
  const result = await pool.query("SELECT 1 FROM parent_students WHERE user_id = $1 AND student_id = $2", [req.user!.id, studentId]);
  return (result.rowCount ?? 0) > 0;
}

portalRouter.get("/children", asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT s.id, s.admission_no AS "admissionNo", s.first_name AS "firstName", s.last_name AS "lastName",
            s.grade, s.class_name AS "className", s.status,
            COALESCE(b.balance, 0)::float8 AS "balanceCents"
     FROM parent_students ps JOIN students s ON s.id = ps.student_id
     LEFT JOIN (
       SELECT i.student_id, SUM(GREATEST(i.amount_cents - COALESCE(p.total, 0), 0)) AS balance
       FROM invoices i LEFT JOIN (SELECT invoice_id, SUM(amount_cents) AS total FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
       GROUP BY i.student_id) b ON b.student_id = s.id
     WHERE ps.user_id = $1 ORDER BY s.first_name`,
    [req.user!.id],
  );
  res.json({ children: result.rows });
}));

portalRouter.get("/children/:id/fees", asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id || !(await owns(req, id))) { res.status(404).json({ error: "Student was not found." }); return; }
  const [invoices, payments] = await Promise.all([
    pool.query(
      `SELECT i.id, i.description, i.amount_cents AS "amountCents", i.due_date AS "dueDate", i.category,
              COALESCE(SUM(p.amount_cents), 0)::float8 AS "paidCents"
       FROM invoices i LEFT JOIN payments p ON p.invoice_id = i.id WHERE i.student_id = $1
       GROUP BY i.id ORDER BY i.due_date DESC`, [id]),
    pool.query(
      `SELECT p.id, p.receipt_no AS "receiptNo", p.amount_cents AS "amountCents", p.paid_on AS "paidOn", p.method, i.description
       FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.student_id = $1
       ORDER BY p.paid_on DESC, p.id DESC LIMIT 50`, [id]),
  ]);
  res.json({ invoices: invoices.rows, payments: payments.rows });
}));

portalRouter.get("/children/:id/attendance", asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id || !(await owns(req, id))) { res.status(404).json({ error: "Student was not found." }); return; }
  const [summary, recent] = await Promise.all([
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'present')::int AS present, COUNT(*) FILTER (WHERE status = 'late')::int AS late,
              COUNT(*) FILTER (WHERE status = 'absent')::int AS absent, COUNT(*)::int AS total
       FROM attendance WHERE student_id = $1`, [id]),
    pool.query(
      `SELECT attendance_date AS date, status FROM attendance WHERE student_id = $1 ORDER BY attendance_date DESC LIMIT 30`, [id]),
  ]);
  res.json({ summary: summary.rows[0], recent: recent.rows });
}));

portalRouter.get("/children/:id/results", asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id || !(await owns(req, id))) { res.status(404).json({ error: "Student was not found." }); return; }
  const result = await pool.query(
    `SELECT e.id, e.name, e.term, e.year, COUNT(m.id)::int AS subjects
     FROM exams e JOIN marks m ON m.exam_id = e.id WHERE m.student_id = $1
     GROUP BY e.id ORDER BY e.year DESC, e.term DESC, e.id DESC`, [id]);
  res.json({ exams: result.rows });
}));

portalRouter.get("/children/:id/report-card/:examId", asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  const examId = intParam(req.params.examId);
  if (!id || !examId || !(await owns(req, id))) { res.status(404).json({ error: "Report card was not found." }); return; }
  const card = await buildReportCard(examId, id);
  if (!card) { res.status(404).json({ error: "Report card was not found." }); return; }
  res.json({ card });
}));

portalRouter.get("/announcements", asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT a.id, a.title, a.body, a.created_at AS "createdAt", c.name AS "className"
     FROM announcements a LEFT JOIN classes c ON c.id = a.class_id
     WHERE a.audience IN ('all', 'parents')
       AND (a.class_id IS NULL OR a.class_id IN (
             SELECT s.class_id FROM parent_students ps JOIN students s ON s.id = ps.student_id WHERE ps.user_id = $1))
     ORDER BY a.created_at DESC LIMIT 50`,
    [req.user!.id],
  );
  res.json({ announcements: result.rows });
}));

portalRouter.get("/notifications", asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT id, title, body, read_at AS "readAt", created_at AS "createdAt"
     FROM notifications WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 50`, [req.user!.id]);
  res.json({ notifications: result.rows, unread: result.rows.filter((n) => !n.readAt).length });
}));

portalRouter.post("/notifications/read-all", asyncRoute(async (req, res) => {
  await pool.query("UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL", [req.user!.id]);
  res.json({ ok: true });
}));
