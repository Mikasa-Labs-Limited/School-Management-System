import { Router } from "express";
import { z } from "zod";
import { asyncRoute, intParam, onlyProvided, pgCode } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";
import { audit } from "../audit.js";

export const studentsRouter = Router();

const SELECT = `
  SELECT s.id, s.admission_no AS "admissionNo", s.first_name AS "firstName", s.last_name AS "lastName",
         s.grade, s.class_name AS "className", s.class_id AS "classId", s.gender,
         s.date_of_birth AS "dateOfBirth", s.guardian_name AS "guardianName",
         s.guardian_phone AS "guardianPhone", s.guardian_email AS "guardianEmail",
         s.guardian_relationship AS "guardianRelationship", s.address, s.status,
         s.enrolled_on AS "enrolledOn",
         tr.name AS "transportRoute", st.pickup_point AS "pickupPoint",
         d.name AS "dorm", sb.bed_no AS "bedNo"
  FROM students s
  LEFT JOIN student_transport st ON st.student_id = s.id
  LEFT JOIN transport_routes tr ON tr.id = st.route_id
  LEFT JOIN student_boarding sb ON sb.student_id = s.id
  LEFT JOIN dorms d ON d.id = sb.dorm_id`;

const text = (max: number) => z.string().trim().max(max);
const optionalDate = z.union([z.string().date(), z.literal("")]).optional().transform((v) => (v ? v : null));

const studentSchema = z.object({
  admissionNo: text(30).optional().default(""),
  firstName: text(80).min(1),
  lastName: text(80).min(1),
  gender: z.enum(["male", "female", ""]).optional().default(""),
  dateOfBirth: optionalDate,
  classId: z.number().int().positive().nullable().optional(),
  grade: text(40).optional().default(""),
  className: text(40).optional().default(""),
  guardianName: text(120).min(1),
  guardianPhone: text(30).optional().default(""),
  guardianEmail: text(254).optional().default(""),
  guardianRelationship: text(40).optional().default(""),
  address: text(200).optional().default(""),
  status: z.enum(["applicant", "active"]).optional().default("active"),
});

async function classInfo(classId: number | null | undefined) {
  if (!classId) return null;
  const result = await pool.query("SELECT id, name, grade FROM classes WHERE id = $1", [classId]);
  return result.rows[0] as { id: number; name: string; grade: string } | undefined ?? null;
}

studentsRouter.get("/", allow("students", "read"), asyncRoute(async (req, res) => {
  const search = String(req.query.search ?? "").trim().slice(0, 100);
  const status = String(req.query.status ?? "");
  const classId = intParam(req.query.classId);
  const result = await pool.query(
    `${SELECT}
     WHERE ($1 = '' OR s.admission_no ILIKE '%' || $1 || '%' OR s.first_name ILIKE '%' || $1 || '%'
            OR s.last_name ILIKE '%' || $1 || '%' OR s.class_name ILIKE '%' || $1 || '%')
       AND ($2 = '' OR s.status = $2)
       AND ($3::int IS NULL OR s.class_id = $3)
     ORDER BY s.last_name, s.first_name LIMIT 500`,
    [search, status, classId],
  );
  res.json({ students: result.rows });
}));

studentsRouter.get("/:id", allow("students", "read"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid student." }); return; }
  const student = await pool.query(`${SELECT} WHERE s.id = $1`, [id]);
  if (!student.rows[0]) { res.status(404).json({ error: "Student was not found." }); return; }
  const [fees, attendance, parents] = await Promise.all([
    pool.query(
      `SELECT COALESCE(SUM(i.amount_cents), 0)::float8 AS billed,
              COALESCE(SUM(p.paid), 0)::float8 AS paid
       FROM invoices i
       LEFT JOIN (SELECT invoice_id, SUM(amount_cents) AS paid FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
       WHERE i.student_id = $1`, [id]),
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'present')::int AS present,
              COUNT(*) FILTER (WHERE status = 'late')::int AS late,
              COUNT(*) FILTER (WHERE status = 'absent')::int AS absent
       FROM attendance WHERE student_id = $1`, [id]),
    pool.query(
      `SELECT u.id, u.full_name AS name, u.email, u.active FROM parent_students ps
       JOIN users u ON u.id = ps.user_id WHERE ps.student_id = $1 ORDER BY u.full_name`, [id]),
  ]);
  res.json({
    student: student.rows[0],
    fees: { billedCents: fees.rows[0].billed, paidCents: fees.rows[0].paid, balanceCents: fees.rows[0].billed - fees.rows[0].paid },
    attendance: attendance.rows[0],
    parentAccounts: parents.rows,
  });
}));

studentsRouter.post("/", allow("students", "write"), asyncRoute(async (req, res) => {
  const parsed = studentSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Complete all required student details." }); return; }
  const v = parsed.data;
  const cls = await classInfo(v.classId);
  if (v.classId && !cls) { res.status(400).json({ error: "The selected class does not exist." }); return; }
  const grade = cls?.grade ?? v.grade;
  const className = cls?.name ?? v.className;
  if (v.status === "active" && (!grade || !className)) {
    res.status(400).json({ error: "Choose a class (or enter a grade and class) for an admitted student." });
    return;
  }
  try {
    const admissionNo = v.admissionNo
      || (v.status === "applicant" ? `APP-${(await pool.query("SELECT nextval('application_seq') AS n")).rows[0].n}` : "");
    if (!admissionNo) { res.status(400).json({ error: "An admission number is required." }); return; }
    const result = await pool.query(
      `INSERT INTO students (admission_no, first_name, last_name, gender, date_of_birth, class_id, grade, class_name,
                             guardian_name, guardian_phone, guardian_email, guardian_relationship, address, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [admissionNo, v.firstName, v.lastName, v.gender, v.dateOfBirth, cls?.id ?? null, grade || "Unassigned",
       className || "Unassigned", v.guardianName, v.guardianPhone, v.guardianEmail, v.guardianRelationship, v.address, v.status],
    );
    await audit(req, v.status === "applicant" ? "application" : "create", "student", result.rows[0].id, `${v.firstName} ${v.lastName} ${admissionNo}`);
    const created = await pool.query(`${SELECT} WHERE s.id = $1`, [result.rows[0].id]);
    res.status(201).json({ student: created.rows[0] });
  } catch (error) {
    if (pgCode(error) === "23505") { res.status(409).json({ error: "That admission number is already in use." }); return; }
    throw error;
  }
}));

const patchSchema = studentSchema.partial().extend({
  status: z.enum(["applicant", "active", "withdrawn", "graduated"]).optional(),
});

const COLUMNS: Record<string, string> = {
  admissionNo: "admission_no", firstName: "first_name", lastName: "last_name", gender: "gender",
  dateOfBirth: "date_of_birth", grade: "grade", className: "class_name", guardianName: "guardian_name",
  guardianPhone: "guardian_phone", guardianEmail: "guardian_email",
  guardianRelationship: "guardian_relationship", address: "address", status: "status",
};

studentsRouter.patch("/:id", allow("students", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  const parsed = patchSchema.safeParse(req.body);
  if (!id || !parsed.success) { res.status(400).json({ error: "Student details are invalid." }); return; }
  const sets: string[] = [];
  const values: unknown[] = [];
  const patch = onlyProvided(req.body, parsed.data);
  const input = patch as Record<string, unknown>;
  if (input.admissionNo === "") delete input.admissionNo;
  for (const [key, column] of Object.entries(COLUMNS)) {
    if (input[key] !== undefined) { values.push(input[key]); sets.push(`${column} = $${values.length}`); }
  }
  if (patch.classId !== undefined) {
    const cls = await classInfo(patch.classId);
    if (patch.classId && !cls) { res.status(400).json({ error: "The selected class does not exist." }); return; }
    values.push(cls?.id ?? null); sets.push(`class_id = $${values.length}`);
    if (cls) {
      values.push(cls.grade); sets.push(`grade = $${values.length}`);
      values.push(cls.name); sets.push(`class_name = $${values.length}`);
    }
  }
  if (!sets.length) { res.status(400).json({ error: "Nothing to update." }); return; }
  values.push(id);
  try {
    const result = await pool.query(`UPDATE students SET ${sets.join(", ")} WHERE id = $${values.length} RETURNING id`, values);
    if (!result.rowCount) { res.status(404).json({ error: "Student was not found." }); return; }
    await audit(req, "update", "student", id, Object.keys(patch).join(", "));
    const updated = await pool.query(`${SELECT} WHERE s.id = $1`, [id]);
    res.json({ student: updated.rows[0] });
  } catch (error) {
    if (pgCode(error) === "23505") { res.status(409).json({ error: "That admission number is already in use." }); return; }
    throw error;
  }
}));

const admitSchema = z.object({
  admissionNo: text(30).optional().default(""),
  classId: z.number().int().positive(),
});

studentsRouter.post("/:id/admit", allow("students", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  const parsed = admitSchema.safeParse(req.body);
  if (!id || !parsed.success) { res.status(400).json({ error: "Choose a class to admit the student into." }); return; }
  const cls = await classInfo(parsed.data.classId);
  if (!cls) { res.status(400).json({ error: "The selected class does not exist." }); return; }
  const admissionNo = parsed.data.admissionNo || `ADM-${new Date().getFullYear()}-${String(id).padStart(4, "0")}`;
  try {
    const result = await pool.query(
      `UPDATE students SET status = 'active', admission_no = $1, class_id = $2, grade = $3, class_name = $4,
                           enrolled_on = CURRENT_DATE
       WHERE id = $5 AND status = 'applicant' RETURNING id`,
      [admissionNo, cls.id, cls.grade, cls.name, id],
    );
    if (!result.rowCount) { res.status(409).json({ error: "Only applicants can be admitted." }); return; }
    await audit(req, "admit", "student", id, admissionNo);
    const admitted = await pool.query(`${SELECT} WHERE s.id = $1`, [id]);
    res.json({ student: admitted.rows[0] });
  } catch (error) {
    if (pgCode(error) === "23505") { res.status(409).json({ error: "That admission number is already in use." }); return; }
    throw error;
  }
}));
