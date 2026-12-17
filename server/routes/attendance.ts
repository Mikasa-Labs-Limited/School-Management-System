import { Router } from "express";
import { z } from "zod";
import { asyncRoute, intParam } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";

export const attendanceRouter = Router();

attendanceRouter.get("/", allow("attendance", "read"), asyncRoute(async (req, res) => {
  const date = z.string().date().safeParse(req.query.date);
  const selectedDate = date.success ? date.data : new Date().toISOString().slice(0, 10);
  const classId = intParam(req.query.classId);
  const result = await pool.query(
    `SELECT s.id AS "studentId", s.admission_no AS "admissionNo",
            s.first_name AS "firstName", s.last_name AS "lastName",
            s.class_name AS "className", a.status
     FROM students s LEFT JOIN attendance a ON a.student_id = s.id AND a.attendance_date = $1
     WHERE s.status = 'active' AND ($2::int IS NULL OR s.class_id = $2)
     ORDER BY s.class_name, s.last_name, s.first_name LIMIT 500`,
    [selectedDate, classId],
  );
  res.json({ date: selectedDate, attendance: result.rows });
}));

const attendanceSchema = z.object({
  date: z.string().date(),
  records: z.array(z.object({
    studentId: z.number().int().positive(),
    status: z.enum(["present", "absent", "late"]),
  })).min(1).max(500),
});

attendanceRouter.put("/", allow("attendance", "write"), asyncRoute(async (req, res) => {
  const parsed = attendanceSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Attendance data is invalid." }); return; }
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
