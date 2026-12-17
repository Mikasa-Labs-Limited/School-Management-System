import { Router } from "express";
import { z } from "zod";
import { asyncRoute, intParam, onlyProvided, pgCode } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";

export const classesRouter = Router();

classesRouter.get("/classes", allow("classes", "read"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT c.id, c.name, c.grade, c.stream, c.class_teacher_id AS "classTeacherId",
            st.full_name AS "classTeacher",
            (SELECT COUNT(*)::int FROM students s WHERE s.class_id = c.id AND s.status = 'active') AS "studentCount"
     FROM classes c LEFT JOIN staff st ON st.id = c.class_teacher_id ORDER BY c.grade, c.name`,
  );
  res.json({ classes: result.rows });
}));

const classSchema = z.object({
  grade: z.string().trim().min(1).max(40),
  stream: z.string().trim().max(40).default(""),
  classTeacherId: z.number().int().positive().nullable().optional(),
});

classesRouter.post("/classes", allow("classes", "write"), asyncRoute(async (req, res) => {
  const parsed = classSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a grade for the class." }); return; }
  const v = parsed.data;
  const name = v.stream ? `${v.grade} ${v.stream}` : v.grade;
  try {
    const result = await pool.query(
      "INSERT INTO classes (name, grade, stream, class_teacher_id) VALUES ($1,$2,$3,$4) RETURNING id",
      [name, v.grade, v.stream, v.classTeacherId ?? null],
    );
    res.status(201).json({ id: result.rows[0].id });
  } catch (error) {
    if (pgCode(error) === "23505") { res.status(409).json({ error: "That class already exists." }); return; }
    throw error;
  }
}));

classesRouter.patch("/classes/:id", allow("classes", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  const parsed = classSchema.partial().safeParse(req.body);
  if (!id || !parsed.success) { res.status(400).json({ error: "Class details are invalid." }); return; }
  const current = await pool.query("SELECT grade, stream, class_teacher_id FROM classes WHERE id = $1", [id]);
  if (!current.rows[0]) { res.status(404).json({ error: "Class was not found." }); return; }
  const patch = onlyProvided(req.body, parsed.data);
  const grade = patch.grade ?? current.rows[0].grade;
  const stream = patch.stream ?? current.rows[0].stream;
  const teacher = patch.classTeacherId === undefined ? current.rows[0].class_teacher_id : patch.classTeacherId;
  const name = stream ? `${grade} ${stream}` : grade;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE classes SET name = $2, grade = $3, stream = $4, class_teacher_id = $5 WHERE id = $1", [id, name, grade, stream, teacher]);
    await client.query("UPDATE students SET class_name = $2, grade = $3 WHERE class_id = $1", [id, name, grade]);
    await client.query("COMMIT");
    res.json({ saved: true });
  } catch (error) {
    await client.query("ROLLBACK");
    if (pgCode(error) === "23505") { res.status(409).json({ error: "That class already exists." }); return; }
    throw error;
  } finally {
    client.release();
  }
}));

/* ---------- Timetable ---------- */
classesRouter.get("/timetable", allow("classes", "read"), asyncRoute(async (req, res) => {
  const classId = intParam(req.query.classId);
  const staffId = intParam(req.query.staffId);
  if (!classId && !staffId) { res.status(400).json({ error: "Choose a class or a teacher." }); return; }
  const result = await pool.query(
    `SELECT t.id, t.class_id AS "classId", c.name AS "className", t.subject_id AS "subjectId", sub.name AS subject,
            t.staff_id AS "staffId", st.full_name AS teacher, t.day_of_week AS "dayOfWeek",
            to_char(t.start_time, 'HH24:MI') AS "startTime", to_char(t.end_time, 'HH24:MI') AS "endTime", t.room
     FROM timetable_slots t JOIN classes c ON c.id = t.class_id JOIN subjects sub ON sub.id = t.subject_id
     LEFT JOIN staff st ON st.id = t.staff_id
     WHERE ($1::int IS NULL OR t.class_id = $1) AND ($2::int IS NULL OR t.staff_id = $2)
     ORDER BY t.day_of_week, t.start_time`,
    [classId, staffId],
  );
  res.json({ slots: result.rows });
}));

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const slotSchema = z.object({
  classId: z.number().int().positive(),
  subjectId: z.number().int().positive(),
  staffId: z.number().int().positive().nullable().optional(),
  dayOfWeek: z.number().int().min(1).max(7),
  startTime: time,
  endTime: time,
  room: z.string().trim().max(40).default(""),
}).refine((v) => v.endTime > v.startTime, { message: "End time must be after start time." });

classesRouter.post("/timetable", allow("classes", "write"), asyncRoute(async (req, res) => {
  const parsed = slotSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Choose a class, subject, day, and a valid start and end time." }); return; }
  const v = parsed.data;
  const clash = await pool.query(
    `SELECT c.name AS "className", st.full_name AS teacher FROM timetable_slots t
     JOIN classes c ON c.id = t.class_id LEFT JOIN staff st ON st.id = t.staff_id
     WHERE t.day_of_week = $1 AND t.start_time < $3::time AND t.end_time > $2::time
       AND (t.class_id = $4 OR ($5::int IS NOT NULL AND t.staff_id = $5)) LIMIT 1`,
    [v.dayOfWeek, v.startTime, v.endTime, v.classId, v.staffId ?? null],
  );
  if (clash.rows[0]) {
    res.status(409).json({ error: `That time overlaps an existing lesson (${clash.rows[0].className}${clash.rows[0].teacher ? `, ${clash.rows[0].teacher}` : ""}).` });
    return;
  }
  const result = await pool.query(
    `INSERT INTO timetable_slots (class_id, subject_id, staff_id, day_of_week, start_time, end_time, room)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [v.classId, v.subjectId, v.staffId ?? null, v.dayOfWeek, v.startTime, v.endTime, v.room],
  );
  res.status(201).json({ id: result.rows[0].id });
}));

classesRouter.delete("/timetable/:id", allow("classes", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid lesson." }); return; }
  await pool.query("DELETE FROM timetable_slots WHERE id = $1", [id]);
  res.json({ deleted: true });
}));
