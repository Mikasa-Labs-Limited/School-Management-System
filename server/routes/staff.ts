import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { asyncRoute, intParam, pgCode } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";

export const staffRouter = Router();

const STAFF_SELECT = `
  SELECT st.id, st.staff_no AS "staffNo", st.full_name AS "fullName", st.job_title AS "jobTitle",
         st.phone, st.email, st.national_id AS "nationalId", st.tsc_no AS "tscNo",
         st.hired_on AS "hiredOn", st.active, st.user_id AS "userId", u.role AS "loginRole",
         COALESCE((SELECT json_agg(json_build_object('id', ta.id, 'subject', sub.name, 'subjectId', sub.id,
                   'class', c.name, 'classId', c.id) ORDER BY c.name, sub.name)
                   FROM teaching_assignments ta JOIN subjects sub ON sub.id = ta.subject_id
                   JOIN classes c ON c.id = ta.class_id WHERE ta.staff_id = st.id), '[]'::json) AS assignments
  FROM staff st LEFT JOIN users u ON u.id = st.user_id`;

staffRouter.get("/staff", allow("staff", "read"), asyncRoute(async (req, res) => {
  const result = await pool.query(`${STAFF_SELECT} ORDER BY st.active DESC, st.full_name`);
  // National ID numbers are HR data: only admin and principal receive them.
  const seesIds = req.user!.role === "admin" || req.user!.role === "principal";
  res.json({ staff: result.rows.map((row) => (seesIds ? row : { ...row, nationalId: "" })) });
}));

const optDate = z.union([z.string().date(), z.literal("")]).optional().transform((v) => (v ? v : null));
const staffSchema = z.object({
  staffNo: z.string().trim().min(1).max(30),
  fullName: z.string().trim().min(1).max(120),
  jobTitle: z.string().trim().max(60).default("Teacher"),
  phone: z.string().trim().max(30).default(""),
  email: z.string().trim().max(254).default(""),
  nationalId: z.string().trim().max(30).default(""),
  tscNo: z.string().trim().max(30).default(""),
  hiredOn: optDate,
  login: z.object({
    email: z.string().email().max(254),
    password: z.string().min(10).max(200),
    role: z.enum(["teacher", "finance", "principal"]).default("teacher"),
  }).optional(),
});

staffRouter.post("/staff", allow("staff", "write"), asyncRoute(async (req, res) => {
  const parsed = staffSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a staff number and name. A login needs a valid email and a password of 10+ characters." }); return; }
  const v = parsed.data;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let userId: number | null = null;
    if (v.login) {
      const hash = await bcrypt.hash(v.login.password, 12);
      const user = await client.query(
        "INSERT INTO users (email, password_hash, full_name, role) VALUES ($1,$2,$3,$4) RETURNING id",
        [v.login.email.toLowerCase(), hash, v.fullName, v.login.role],
      );
      userId = user.rows[0].id;
    }
    const created = await client.query(
      `INSERT INTO staff (user_id, staff_no, full_name, job_title, phone, email, national_id, tsc_no, hired_on)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [userId, v.staffNo, v.fullName, v.jobTitle, v.phone, v.email, v.nationalId, v.tscNo, v.hiredOn],
    );
    await client.query("COMMIT");
    res.status(201).json({ id: created.rows[0].id });
  } catch (error) {
    await client.query("ROLLBACK");
    if (pgCode(error) === "23505") { res.status(409).json({ error: "That staff number or login email is already in use." }); return; }
    throw error;
  } finally {
    client.release();
  }
}));

const staffPatch = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  jobTitle: z.string().trim().max(60).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().max(254).optional(),
  active: z.boolean().optional(),
});

staffRouter.patch("/staff/:id", allow("staff", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  const parsed = staffPatch.safeParse(req.body);
  if (!id || !parsed.success) { res.status(400).json({ error: "Staff details are invalid." }); return; }
  const v = parsed.data;
  const result = await pool.query(
    `UPDATE staff SET full_name = COALESCE($2, full_name), job_title = COALESCE($3, job_title),
                      phone = COALESCE($4, phone), email = COALESCE($5, email), active = COALESCE($6, active)
     WHERE id = $1 RETURNING user_id`,
    [id, v.fullName ?? null, v.jobTitle ?? null, v.phone ?? null, v.email ?? null, v.active ?? null],
  );
  if (!result.rowCount) { res.status(404).json({ error: "Staff member was not found." }); return; }
  if (v.active === false && result.rows[0].user_id) {
    await pool.query("UPDATE users SET active = FALSE WHERE id = $1", [result.rows[0].user_id]);
  }
  res.json({ saved: true });
}));

/* ---------- Subjects ---------- */
staffRouter.get("/subjects", allow("classes", "read"), asyncRoute(async (_req, res) => {
  const result = await pool.query("SELECT id, code, name FROM subjects ORDER BY name");
  res.json({ subjects: result.rows });
}));

const subjectSchema = z.object({ code: z.string().trim().min(1).max(12), name: z.string().trim().min(1).max(80) });
staffRouter.post("/subjects", allow("classes", "write"), asyncRoute(async (req, res) => {
  const parsed = subjectSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a subject code and name." }); return; }
  try {
    const result = await pool.query("INSERT INTO subjects (code, name) VALUES ($1,$2) RETURNING id", [parsed.data.code.toUpperCase(), parsed.data.name]);
    res.status(201).json({ id: result.rows[0].id });
  } catch (error) {
    if (pgCode(error) === "23505") { res.status(409).json({ error: "That subject code is already in use." }); return; }
    throw error;
  }
}));

/* ---------- Teaching assignments (subjects + classes per teacher) ---------- */
const assignmentSchema = z.object({
  staffId: z.number().int().positive(),
  subjectId: z.number().int().positive(),
  classId: z.number().int().positive(),
});
staffRouter.post("/teaching-assignments", allow("staff", "write"), asyncRoute(async (req, res) => {
  const parsed = assignmentSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Choose a teacher, subject and class." }); return; }
  try {
    const result = await pool.query(
      "INSERT INTO teaching_assignments (staff_id, subject_id, class_id) VALUES ($1,$2,$3) RETURNING id",
      [parsed.data.staffId, parsed.data.subjectId, parsed.data.classId],
    );
    res.status(201).json({ id: result.rows[0].id });
  } catch (error) {
    if (pgCode(error) === "23505") { res.status(409).json({ error: "That assignment already exists." }); return; }
    if (pgCode(error) === "23503") { res.status(400).json({ error: "Teacher, subject or class does not exist." }); return; }
    throw error;
  }
}));

staffRouter.delete("/teaching-assignments/:id", allow("staff", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid assignment." }); return; }
  await pool.query("DELETE FROM teaching_assignments WHERE id = $1", [id]);
  res.json({ deleted: true });
}));
