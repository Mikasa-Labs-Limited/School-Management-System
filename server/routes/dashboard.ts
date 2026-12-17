import { Router } from "express";
import { asyncRoute } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";
import { BALANCES_SQL } from "./fees.js";

export const dashboardRouter = Router();

/** One call for the headteacher/admin home screen. */
dashboardRouter.get("/dashboard", allow("dashboard", "read"), asyncRoute(async (_req, res) => {
  const [students, today, trend, fees, month, arrears, latestExam, library, announcements, classes] = await Promise.all([
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE s.status = 'active')::int AS active,
              COUNT(*) FILTER (WHERE s.status = 'applicant')::int AS applicants,
              COUNT(*) FILTER (WHERE s.status = 'active' AND s.gender = 'male')::int AS boys,
              COUNT(*) FILTER (WHERE s.status = 'active' AND s.gender = 'female')::int AS girls,
              COUNT(*) FILTER (WHERE s.status = 'active' AND EXISTS (SELECT 1 FROM student_boarding b WHERE b.student_id = s.id))::int AS boarders,
              COUNT(*) FILTER (WHERE s.status = 'active' AND EXISTS (SELECT 1 FROM student_transport t WHERE t.student_id = s.id))::int AS "onTransport"
       FROM students s`),
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'present')::int AS present, COUNT(*) FILTER (WHERE status = 'absent')::int AS absent,
              COUNT(*) FILTER (WHERE status = 'late')::int AS late FROM attendance WHERE attendance_date = CURRENT_DATE`),
    pool.query(
      `SELECT attendance_date::text AS date,
              ROUND(100.0 * COUNT(*) FILTER (WHERE status IN ('present', 'late')) / COUNT(*), 1)::float8 AS rate
       FROM attendance WHERE attendance_date > CURRENT_DATE - 7 GROUP BY attendance_date ORDER BY attendance_date`),
    pool.query(
      `SELECT COALESCE(SUM("billedCents"), 0)::float8 AS billed, COALESCE(SUM("paidCents"), 0)::float8 AS collected,
              COALESCE(SUM("balanceCents"), 0)::float8 AS outstanding, COALESCE(SUM("arrearsCents"), 0)::float8 AS arrears
       FROM (${BALANCES_SQL}) b`, [null]),
    pool.query(
      `SELECT COALESCE(SUM(amount_cents), 0)::float8 AS collected FROM payments
       WHERE date_trunc('month', paid_on) = date_trunc('month', CURRENT_DATE)`),
    pool.query(`SELECT * FROM (${BALANCES_SQL}) b WHERE b."arrearsCents" > 0 ORDER BY b."arrearsCents" DESC LIMIT 5`, [null]),
    pool.query(`SELECT id, name, term, year FROM exams WHERE EXISTS (SELECT 1 FROM marks m WHERE m.exam_id = exams.id)
                ORDER BY year DESC, term DESC, id DESC LIMIT 1`),
    pool.query(
      `SELECT COUNT(*)::int AS open, COUNT(*) FILTER (WHERE due_on < CURRENT_DATE)::int AS overdue
       FROM book_loans WHERE returned_on IS NULL`),
    pool.query(`SELECT id, title, created_at AS "createdAt" FROM announcements ORDER BY created_at DESC LIMIT 4`),
    pool.query("SELECT COUNT(*)::int AS total FROM classes"),
  ]);

  let classMeans: { className: string; mean: number }[] = [];
  if (latestExam.rows[0]) {
    const means = await pool.query(
      `SELECT s.class_name AS "className", ROUND(AVG(m.score * 100.0 / m.out_of), 1)::float8 AS mean
       FROM marks m JOIN students s ON s.id = m.student_id WHERE m.exam_id = $1
       GROUP BY s.class_name ORDER BY s.class_name`, [latestExam.rows[0].id]);
    classMeans = means.rows;
  }

  const f = fees.rows[0];
  res.json({
    students: students.rows[0],
    attendance: { today: today.rows[0], trend: trend.rows },
    fees: {
      billedCents: f.billed, collectedCents: f.collected, outstandingCents: f.outstanding, arrearsCents: f.arrears,
      collectionRate: f.billed > 0 ? Math.round((f.collected / f.billed) * 1000) / 10 : 0,
      collectedThisMonthCents: month.rows[0].collected,
      topArrears: arrears.rows,
    },
    exams: { latest: latestExam.rows[0] ?? null, classMeans },
    library: library.rows[0],
    classes: classes.rows[0].total,
    announcements: announcements.rows,
  });
}));
