import { Router } from "express";
import { z } from "zod";
import { asyncRoute, intParam, pgCode, type AuthRequest } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";
import { audit } from "../audit.js";
import { buildReportCard, loadScale } from "../reportcard.js";

export const examsRouter = Router();

examsRouter.get("/grading-scale", allow("exams", "read"), asyncRoute(async (_req, res) => {
  res.json({ scale: await loadScale() });
}));

examsRouter.get("/exams", allow("exams", "read"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT e.id, e.name, e.term, e.year, e.start_date AS "startDate", COUNT(m.id)::int AS "markCount"
     FROM exams e LEFT JOIN marks m ON m.exam_id = e.id
     GROUP BY e.id ORDER BY e.year DESC, e.term DESC, e.id DESC`,
  );
  res.json({ exams: result.rows });
}));

const examSchema = z.object({
  name: z.string().trim().min(1).max(80),
  term: z.string().trim().min(1).max(20),
  year: z.number().int().min(2000).max(2100),
  startDate: z.union([z.string().date(), z.literal("")]).optional().transform((v) => (v ? v : null)),
});

examsRouter.post("/exams", allow("exams", "write"), asyncRoute(async (req, res) => {
  if (req.user!.role === "teacher") { res.status(403).json({ error: "Only the headteacher or an administrator can create exams." }); return; }
  const parsed = examSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter the exam name, term and year." }); return; }
  try {
    const result = await pool.query(
      "INSERT INTO exams (name, term, year, start_date) VALUES ($1,$2,$3,$4) RETURNING id",
      [parsed.data.name, parsed.data.term, parsed.data.year, parsed.data.startDate],
    );
    res.status(201).json({ id: result.rows[0].id });
  } catch (error) {
    if (pgCode(error) === "23505") { res.status(409).json({ error: "That exam already exists for the term." }); return; }
    throw error;
  }
}));

/** Teachers may only enter marks for a subject and class they are assigned to. */
async function teacherMayMark(req: AuthRequest, classId: number, subjectId: number) {
  if (req.user!.role !== "teacher") return true;
  const result = await pool.query(
    `SELECT 1 FROM teaching_assignments ta JOIN staff st ON st.id = ta.staff_id
     WHERE st.user_id = $1 AND ta.class_id = $2 AND ta.subject_id = $3`,
    [req.user!.id, classId, subjectId],
  );
  return (result.rowCount ?? 0) > 0;
}

examsRouter.get("/marks", allow("exams", "read"), asyncRoute(async (req, res) => {
  const examId = intParam(req.query.examId);
  const classId = intParam(req.query.classId);
  const subjectId = intParam(req.query.subjectId);
  if (!examId || !classId || !subjectId) { res.status(400).json({ error: "Choose an exam, class and subject." }); return; }
  const result = await pool.query(
    `SELECT s.id AS "studentId", s.admission_no AS "admissionNo", s.first_name AS "firstName",
            s.last_name AS "lastName", m.score::float8 AS score, m.out_of AS "outOf"
     FROM students s LEFT JOIN marks m ON m.student_id = s.id AND m.exam_id = $1 AND m.subject_id = $3
     WHERE s.class_id = $2 AND s.status = 'active' ORDER BY s.last_name, s.first_name`,
    [examId, classId, subjectId],
  );
  res.json({ marks: result.rows, canEdit: await teacherMayMark(req as AuthRequest, classId, subjectId) });
}));

const marksSchema = z.object({
  examId: z.number().int().positive(),
  classId: z.number().int().positive(),
  subjectId: z.number().int().positive(),
  outOf: z.number().int().positive().max(1000).default(100),
  records: z.array(z.object({
    studentId: z.number().int().positive(),
    score: z.number().min(0).nullable(),
  })).min(1).max(500),
});

examsRouter.put("/marks", allow("exams", "write"), asyncRoute(async (req, res) => {
  const parsed = marksSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Marks data is invalid." }); return; }
  const { examId, classId, subjectId, outOf, records } = parsed.data;
  if (records.some((r) => r.score !== null && r.score > outOf)) {
    res.status(400).json({ error: `A score cannot be higher than ${outOf}.` });
    return;
  }
  if (!(await teacherMayMark(req, classId, subjectId))) {
    res.status(403).json({ error: "You can only enter marks for subjects and classes assigned to you." });
    return;
  }
  const members = await pool.query("SELECT id FROM students WHERE class_id = $1", [classId]);
  const allowed = new Set(members.rows.map((r) => r.id as number));
  if (records.some((r) => !allowed.has(r.studentId))) {
    res.status(400).json({ error: "Some students do not belong to the selected class." });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const r of records) {
      if (r.score === null) {
        await client.query("DELETE FROM marks WHERE exam_id = $1 AND student_id = $2 AND subject_id = $3", [examId, r.studentId, subjectId]);
      } else {
        await client.query(
          `INSERT INTO marks (exam_id, student_id, subject_id, score, out_of, entered_by)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (exam_id, student_id, subject_id)
           DO UPDATE SET score = EXCLUDED.score, out_of = EXCLUDED.out_of, entered_by = EXCLUDED.entered_by, updated_at = NOW()`,
          [examId, r.studentId, subjectId, r.score, outOf, req.user!.id],
        );
      }
    }
    await client.query("COMMIT");
    await audit(req, "marks_entry", "exam", examId, `class ${classId} subject ${subjectId}: ${records.length} marks`);
    res.json({ saved: records.length });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

examsRouter.get("/report-cards", allow("exams", "read"), asyncRoute(async (req, res) => {
  const examId = intParam(req.query.examId);
  const studentId = intParam(req.query.studentId);
  const classId = intParam(req.query.classId);
  if (!examId || (!studentId && !classId)) { res.status(400).json({ error: "Choose an exam and a student or class." }); return; }
  const scale = await loadScale();
  if (studentId) {
    const card = await buildReportCard(examId, studentId, scale);
    if (!card) { res.status(404).json({ error: "Report card was not found." }); return; }
    res.json({ cards: [card] });
    return;
  }
  const members = await pool.query(
    "SELECT id FROM students WHERE class_id = $1 AND status = 'active' ORDER BY last_name, first_name LIMIT 120", [classId]);
  const cards = [];
  for (const row of members.rows) {
    const card = await buildReportCard(examId, row.id, scale);
    if (card && card.subjects.length) cards.push(card);
  }
  res.json({ cards });
}));

const remarkSchema = z.object({
  examId: z.number().int().positive(),
  studentId: z.number().int().positive(),
  teacherRemark: z.string().trim().max(300).optional(),
  principalRemark: z.string().trim().max(300).optional(),
});

examsRouter.put("/report-remarks", allow("exams", "write"), asyncRoute(async (req, res) => {
  const parsed = remarkSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Remark details are invalid." }); return; }
  const { examId, studentId } = parsed.data;
  const isTeacher = req.user!.role === "teacher";
  const teacher = parsed.data.teacherRemark;
  const principal = isTeacher ? undefined : parsed.data.principalRemark;
  await pool.query(
    `INSERT INTO report_remarks (exam_id, student_id, teacher_remark, principal_remark)
     VALUES ($1, $2, COALESCE($3, ''), COALESCE($4, ''))
     ON CONFLICT (exam_id, student_id) DO UPDATE SET
       teacher_remark = COALESCE($3, report_remarks.teacher_remark),
       principal_remark = COALESCE($4, report_remarks.principal_remark)`,
    [examId, studentId, teacher ?? null, principal ?? null],
  );
  res.json({ saved: true });
}));
