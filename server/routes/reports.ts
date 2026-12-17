import { Router } from "express";
import { z } from "zod";
import { asyncRoute, intParam, type AuthRequest } from "../auth.js";
import { pool } from "../db.js";
import { allow, PERMISSIONS, type ModuleKey } from "../permissions.js";
import { BALANCES_SQL } from "./fees.js";
import { loadScale } from "../reportcard.js";

export const reportsRouter = Router();
reportsRouter.use(allow("reports", "read"));

type ColType = "text" | "number" | "money" | "percent" | "date";
type Column = { key: string; label: string; type: ColType };
type Report = { title: string; columns: Column[]; rows: Record<string, unknown>[]; totals?: Record<string, unknown> };

/** Which roles may open which report family (finance: fees; teachers: attendance + exams). */
const FAMILY_ACCESS: Record<string, ModuleKey[]> = { students: ["students"], fees: ["fees"], attendance: ["attendance"], exams: ["exams"] };

reportsRouter.get("/:family", asyncRoute(async (req, res) => {
  const family = String(req.params.family);
  const module = FAMILY_ACCESS[family];
  if (!module) { res.status(404).json({ error: "Unknown report." }); return; }
  if (!PERMISSIONS[module[0]].read.includes((req as AuthRequest).user!.role)) {
    res.status(403).json({ error: "You do not have permission to view this report." });
    return;
  }
  const type = String(req.query.type ?? "");
  const classId = intParam(req.query.classId);
  const from = z.string().date().safeParse(req.query.from);
  const to = z.string().date().safeParse(req.query.to);
  const examId = intParam(req.query.examId);
  let report: Report | null = null;

  if (family === "students") {
    if (type === "register") {
      const r = await pool.query(
        `SELECT s.admission_no AS "admissionNo", s.first_name || ' ' || s.last_name AS name, s.gender, s.class_name AS "className",
                s.guardian_name AS guardian, s.guardian_phone AS phone, s.status, s.enrolled_on AS "enrolledOn"
         FROM students s WHERE ($1::int IS NULL OR s.class_id = $1) ORDER BY s.class_name, s.last_name, s.first_name`, [classId]);
      report = { title: "Student register", rows: r.rows, columns: [
        { key: "admissionNo", label: "Admission no.", type: "text" }, { key: "name", label: "Name", type: "text" },
        { key: "gender", label: "Gender", type: "text" }, { key: "className", label: "Class", type: "text" },
        { key: "guardian", label: "Guardian", type: "text" }, { key: "phone", label: "Phone", type: "text" },
        { key: "status", label: "Status", type: "text" }, { key: "enrolledOn", label: "Enrolled", type: "date" }] };
    } else {
      const r = await pool.query(
        `SELECT s.class_name AS "className", COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE s.gender = 'male')::int AS boys, COUNT(*) FILTER (WHERE s.gender = 'female')::int AS girls,
                COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM student_boarding b WHERE b.student_id = s.id))::int AS boarders,
                COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM student_transport t WHERE t.student_id = s.id))::int AS transport
         FROM students s WHERE s.status = 'active' GROUP BY s.class_name ORDER BY s.class_name`);
      const sum = (k: string) => r.rows.reduce((n, row) => n + Number(row[k]), 0);
      report = { title: "Enrolment by class", rows: r.rows, columns: [
        { key: "className", label: "Class", type: "text" }, { key: "total", label: "Students", type: "number" },
        { key: "boys", label: "Boys", type: "number" }, { key: "girls", label: "Girls", type: "number" },
        { key: "boarders", label: "Boarders", type: "number" }, { key: "transport", label: "Transport", type: "number" }],
        totals: { className: "Total", total: sum("total"), boys: sum("boys"), girls: sum("girls"), boarders: sum("boarders"), transport: sum("transport") } };
    }
  }

  if (family === "fees") {
    if (type === "arrears") {
      const r = await pool.query(
        `SELECT * FROM (${BALANCES_SQL}) b WHERE b."arrearsCents" > 0 ORDER BY b."arrearsCents" DESC`, [classId]);
      report = { title: "Fee arrears", rows: r.rows, columns: [
        { key: "admissionNo", label: "Admission no.", type: "text" }, { key: "lastName", label: "Surname", type: "text" },
        { key: "firstName", label: "First name", type: "text" }, { key: "className", label: "Class", type: "text" },
        { key: "guardianPhone", label: "Guardian phone", type: "text" }, { key: "billedCents", label: "Billed", type: "money" },
        { key: "paidCents", label: "Paid", type: "money" }, { key: "arrearsCents", label: "Arrears", type: "money" }],
        totals: { admissionNo: "Total", arrearsCents: r.rows.reduce((n, row) => n + row.arrearsCents, 0) } };
    } else if (type === "payments") {
      const r = await pool.query(
        `SELECT p.paid_on AS "paidOn", p.receipt_no AS "receiptNo", s.admission_no AS "admissionNo",
                s.first_name || ' ' || s.last_name AS student, p.method, p.amount_cents::float8 AS "amountCents"
         FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN students s ON s.id = i.student_id
         WHERE ($1::date IS NULL OR p.paid_on >= $1) AND ($2::date IS NULL OR p.paid_on <= $2)
           AND ($3::int IS NULL OR s.class_id = $3) ORDER BY p.paid_on DESC, p.id DESC`,
        [from.success ? from.data : null, to.success ? to.data : null, classId]);
      report = { title: "Payments received", rows: r.rows, columns: [
        { key: "paidOn", label: "Date", type: "date" }, { key: "receiptNo", label: "Receipt", type: "text" },
        { key: "admissionNo", label: "Admission no.", type: "text" }, { key: "student", label: "Student", type: "text" },
        { key: "method", label: "Method", type: "text" }, { key: "amountCents", label: "Amount", type: "money" }],
        totals: { paidOn: "Total", amountCents: r.rows.reduce((n, row) => n + row.amountCents, 0) } };
    } else {
      const r = await pool.query(
        `SELECT "className", COUNT(*)::int AS students, SUM("billedCents")::float8 AS "billedCents", SUM("paidCents")::float8 AS "paidCents",
                SUM("balanceCents")::float8 AS "balanceCents", SUM("arrearsCents")::float8 AS "arrearsCents"
         FROM (${BALANCES_SQL}) b GROUP BY "className" ORDER BY "className"`, [null]);
      const sum = (k: string) => r.rows.reduce((n, row) => n + row[k], 0);
      report = { title: "Fee summary by class", rows: r.rows.map((row) => ({ ...row, rate: row.billedCents > 0 ? (row.paidCents / row.billedCents) * 100 : 0 })), columns: [
        { key: "className", label: "Class", type: "text" }, { key: "students", label: "Students", type: "number" },
        { key: "billedCents", label: "Billed", type: "money" }, { key: "paidCents", label: "Collected", type: "money" },
        { key: "balanceCents", label: "Balance", type: "money" }, { key: "arrearsCents", label: "Overdue", type: "money" },
        { key: "rate", label: "Collection", type: "percent" }],
        totals: { className: "Total", students: sum("students"), billedCents: sum("billedCents"), paidCents: sum("paidCents"), balanceCents: sum("balanceCents"), arrearsCents: sum("arrearsCents") } };
    }
  }

  if (family === "attendance") {
    const range = [from.success ? from.data : null, to.success ? to.data : null, classId];
    if (type === "daily") {
      const r = await pool.query(
        `SELECT a.attendance_date AS date, COUNT(*) FILTER (WHERE a.status = 'present')::int AS present,
                COUNT(*) FILTER (WHERE a.status = 'late')::int AS late, COUNT(*) FILTER (WHERE a.status = 'absent')::int AS absent,
                ROUND(100.0 * COUNT(*) FILTER (WHERE a.status IN ('present','late')) / COUNT(*), 1)::float8 AS rate
         FROM attendance a JOIN students s ON s.id = a.student_id
         WHERE ($1::date IS NULL OR a.attendance_date >= $1) AND ($2::date IS NULL OR a.attendance_date <= $2) AND ($3::int IS NULL OR s.class_id = $3)
         GROUP BY a.attendance_date ORDER BY a.attendance_date DESC`, range);
      report = { title: "Daily attendance", rows: r.rows, columns: [
        { key: "date", label: "Date", type: "date" }, { key: "present", label: "Present", type: "number" },
        { key: "late", label: "Late", type: "number" }, { key: "absent", label: "Absent", type: "number" }, { key: "rate", label: "Attendance", type: "percent" }] };
    } else {
      const r = await pool.query(
        `SELECT s.admission_no AS "admissionNo", s.first_name || ' ' || s.last_name AS student, s.class_name AS "className",
                COUNT(*) FILTER (WHERE a.status = 'present')::int AS present, COUNT(*) FILTER (WHERE a.status = 'late')::int AS late,
                COUNT(*) FILTER (WHERE a.status = 'absent')::int AS absent, COUNT(a.id)::int AS days,
                CASE WHEN COUNT(a.id) = 0 THEN 0 ELSE ROUND(100.0 * COUNT(*) FILTER (WHERE a.status IN ('present','late')) / COUNT(a.id), 1) END::float8 AS rate
         FROM students s LEFT JOIN attendance a ON a.student_id = s.id
           AND ($1::date IS NULL OR a.attendance_date >= $1) AND ($2::date IS NULL OR a.attendance_date <= $2)
         WHERE s.status = 'active' AND ($3::int IS NULL OR s.class_id = $3)
         GROUP BY s.id ORDER BY rate ASC, s.last_name`, range);
      report = { title: "Attendance by student", rows: r.rows, columns: [
        { key: "admissionNo", label: "Admission no.", type: "text" }, { key: "student", label: "Student", type: "text" },
        { key: "className", label: "Class", type: "text" }, { key: "present", label: "Present", type: "number" },
        { key: "late", label: "Late", type: "number" }, { key: "absent", label: "Absent", type: "number" },
        { key: "days", label: "Days marked", type: "number" }, { key: "rate", label: "Attendance", type: "percent" }] };
    }
  }

  if (family === "exams") {
    if (!examId) { res.status(400).json({ error: "Choose an exam." }); return; }
    const scale = await loadScale();
    if (type === "subjects") {
      const r = await pool.query(
        `SELECT sub.name AS subject, COUNT(*)::int AS entries, ROUND(AVG(m.score * 100.0 / m.out_of), 1)::float8 AS mean,
                ROUND(MAX(m.score * 100.0 / m.out_of), 1)::float8 AS highest, ROUND(MIN(m.score * 100.0 / m.out_of), 1)::float8 AS lowest
         FROM marks m JOIN subjects sub ON sub.id = m.subject_id JOIN students s ON s.id = m.student_id
         WHERE m.exam_id = $1 AND ($2::int IS NULL OR s.class_id = $2) GROUP BY sub.id ORDER BY mean DESC`, [examId, classId]);
      report = { title: "Subject performance", rows: r.rows, columns: [
        { key: "subject", label: "Subject", type: "text" }, { key: "entries", label: "Entries", type: "number" },
        { key: "mean", label: "Mean %", type: "percent" }, { key: "highest", label: "Highest %", type: "percent" }, { key: "lowest", label: "Lowest %", type: "percent" }] };
    } else if (type === "distribution") {
      const r = await pool.query(
        `SELECT m.score * 100.0 / m.out_of AS pct FROM marks m JOIN students s ON s.id = m.student_id
         WHERE m.exam_id = $1 AND ($2::int IS NULL OR s.class_id = $2)`, [examId, classId]);
      const counts = new Map<string, number>(scale.map((b) => [b.level, 0]));
      for (const row of r.rows) {
        const pct = Math.round(Number(row.pct));
        const band = scale.find((b) => pct >= b.minPct && pct <= b.maxPct);
        if (band) counts.set(band.level, (counts.get(band.level) ?? 0) + 1);
      }
      const total = r.rows.length;
      report = { title: "CBC level distribution (all subject entries)", rows: scale.map((b) => ({
        level: b.level, label: b.label, range: `${b.minPct}-${b.maxPct}%`, entries: counts.get(b.level) ?? 0,
        share: total ? ((counts.get(b.level) ?? 0) / total) * 100 : 0 })), columns: [
        { key: "level", label: "Level", type: "text" }, { key: "label", label: "Performance", type: "text" },
        { key: "range", label: "Range", type: "text" }, { key: "entries", label: "Entries", type: "number" }, { key: "share", label: "Share", type: "percent" }] };
    } else if (type === "ranking") {
      const r = await pool.query(
        `SELECT s.admission_no AS "admissionNo", s.first_name || ' ' || s.last_name AS student, s.class_name AS "className",
                COUNT(*)::int AS subjects, ROUND(AVG(m.score * 100.0 / m.out_of), 1)::float8 AS mean
         FROM marks m JOIN students s ON s.id = m.student_id
         WHERE m.exam_id = $1 AND ($2::int IS NULL OR s.class_id = $2) GROUP BY s.id ORDER BY mean DESC, s.last_name`, [examId, classId]);
      report = { title: "Student ranking", rows: r.rows.map((row, i) => ({ position: i + 1, ...row })), columns: [
        { key: "position", label: "Pos.", type: "number" }, { key: "admissionNo", label: "Admission no.", type: "text" },
        { key: "student", label: "Student", type: "text" }, { key: "className", label: "Class", type: "text" },
        { key: "subjects", label: "Subjects", type: "number" }, { key: "mean", label: "Mean %", type: "percent" }] };
    } else {
      const r = await pool.query(
        `SELECT s.class_name AS "className", COUNT(DISTINCT m.student_id)::int AS students,
                ROUND(AVG(m.score * 100.0 / m.out_of), 1)::float8 AS mean
         FROM marks m JOIN students s ON s.id = m.student_id WHERE m.exam_id = $1 GROUP BY s.class_name ORDER BY mean DESC`, [examId]);
      report = { title: "Class performance", rows: r.rows, columns: [
        { key: "className", label: "Class", type: "text" }, { key: "students", label: "Students", type: "number" }, { key: "mean", label: "Mean %", type: "percent" }] };
    }
  }

  res.json({ report });
}));
