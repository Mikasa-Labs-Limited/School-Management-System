import { pool } from "./db.js";
import { schoolName } from "./auth.js";

export type Band = { level: string; label: string; minPct: number; maxPct: number; points: number };

export async function loadScale(): Promise<Band[]> {
  const result = await pool.query(
    `SELECT level, label, min_pct AS "minPct", max_pct AS "maxPct", points FROM grading_scale ORDER BY min_pct DESC`,
  );
  return result.rows;
}

export function bandFor(scale: Band[], percent: number): Band {
  const rounded = Math.round(percent);
  return scale.find((b) => rounded >= b.minPct && rounded <= b.maxPct) ?? scale[scale.length - 1];
}

/** Builds one learner's report card for one exam, including class position. */
export async function buildReportCard(examId: number, studentId: number, scale?: Band[]) {
  const bands = scale ?? (await loadScale());
  const [exam, student, marks, remarks] = await Promise.all([
    pool.query("SELECT id, name, term, year FROM exams WHERE id = $1", [examId]),
    pool.query(
      `SELECT id, admission_no AS "admissionNo", first_name AS "firstName", last_name AS "lastName",
              grade, class_name AS "className", class_id AS "classId", gender
       FROM students WHERE id = $1`, [studentId]),
    pool.query(
      `SELECT sub.id AS "subjectId", sub.code, sub.name AS subject, m.score::float8 AS score, m.out_of AS "outOf"
       FROM marks m JOIN subjects sub ON sub.id = m.subject_id
       WHERE m.exam_id = $1 AND m.student_id = $2 ORDER BY sub.name`, [examId, studentId]),
    pool.query(
      `SELECT teacher_remark AS "teacherRemark", principal_remark AS "principalRemark"
       FROM report_remarks WHERE exam_id = $1 AND student_id = $2`, [examId, studentId]),
  ]);
  if (!exam.rows[0] || !student.rows[0]) return null;

  const subjects = marks.rows.map((m) => {
    const percent = (m.score / m.outOf) * 100;
    const band = bandFor(bands, percent);
    return { ...m, percent: Math.round(percent * 10) / 10, level: band.level, label: band.label, points: band.points };
  });
  const mean = subjects.length ? subjects.reduce((sum, s) => sum + s.percent, 0) / subjects.length : 0;
  const overall = subjects.length ? bandFor(bands, mean) : null;

  let position: number | null = null;
  let classSize = 0;
  const classId = student.rows[0].classId;
  if (classId && subjects.length) {
    const peers = await pool.query(
      `SELECT m.student_id, AVG(m.score * 100.0 / m.out_of)::float8 AS mean
       FROM marks m JOIN students s ON s.id = m.student_id
       WHERE m.exam_id = $1 AND s.class_id = $2 GROUP BY m.student_id`, [examId, classId]);
    classSize = peers.rows.length;
    position = 1 + peers.rows.filter((p) => p.mean > mean + 1e-9).length;
  }

  return {
    school: schoolName(),
    exam: exam.rows[0],
    student: student.rows[0],
    subjects,
    totalPoints: subjects.reduce((sum, s) => sum + s.points, 0),
    meanPercent: Math.round(mean * 10) / 10,
    overallLevel: overall?.level ?? null,
    overallLabel: overall?.label ?? null,
    position,
    classSize,
    remarks: remarks.rows[0] ?? { teacherRemark: "", principalRemark: "" },
    scale: bands,
  };
}
