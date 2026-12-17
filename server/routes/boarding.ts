import { Router } from "express";
import { z } from "zod";
import { asyncRoute, intParam, onlyProvided, pgCode } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";

export const boardingRouter = Router();

boardingRouter.get("/dorms", allow("boarding", "read"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT d.id, d.name, d.gender, d.capacity, d.fee_cents AS "feeCents", COUNT(sb.student_id)::int AS occupied
     FROM dorms d LEFT JOIN student_boarding sb ON sb.dorm_id = d.id
     GROUP BY d.id ORDER BY d.name`,
  );
  res.json({ dorms: result.rows });
}));

const dormSchema = z.object({
  name: z.string().trim().min(1).max(80),
  gender: z.enum(["boys", "girls", "mixed"]).default("mixed"),
  capacity: z.number().int().positive().max(1000),
  feeCents: z.number().int().min(0).max(100_000_000).default(0),
});

boardingRouter.post("/dorms", allow("boarding", "write"), asyncRoute(async (req, res) => {
  const parsed = dormSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a dorm name and capacity." }); return; }
  const v = parsed.data;
  try {
    const result = await pool.query(
      "INSERT INTO dorms (name, gender, capacity, fee_cents) VALUES ($1,$2,$3,$4) RETURNING id",
      [v.name, v.gender, v.capacity, v.feeCents],
    );
    res.status(201).json({ id: result.rows[0].id });
  } catch (error) {
    if (pgCode(error) === "23505") { res.status(409).json({ error: "A dorm with that name already exists." }); return; }
    throw error;
  }
}));

boardingRouter.patch("/dorms/:id", allow("boarding", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  const parsed = dormSchema.partial().safeParse(req.body);
  if (!id || !parsed.success) { res.status(400).json({ error: "Dorm details are invalid." }); return; }
  const v = onlyProvided(req.body, parsed.data);
  const result = await pool.query(
    `UPDATE dorms SET name = COALESCE($2, name), gender = COALESCE($3, gender),
       capacity = COALESCE($4, capacity), fee_cents = COALESCE($5, fee_cents) WHERE id = $1`,
    [id, v.name ?? null, v.gender ?? null, v.capacity ?? null, v.feeCents ?? null],
  );
  if (!result.rowCount) { res.status(404).json({ error: "Dorm was not found." }); return; }
  res.json({ saved: true });
}));

boardingRouter.get("/students", allow("boarding", "read"), asyncRoute(async (req, res) => {
  const dormId = intParam(req.query.dormId);
  const result = await pool.query(
    `SELECT s.id AS "studentId", s.admission_no AS "admissionNo", s.first_name AS "firstName", s.last_name AS "lastName",
            s.class_name AS "className", s.gender, d.id AS "dormId", d.name AS dorm, sb.bed_no AS "bedNo",
            d.fee_cents AS "feeCents"
     FROM student_boarding sb JOIN students s ON s.id = sb.student_id JOIN dorms d ON d.id = sb.dorm_id
     WHERE s.status = 'active' AND ($1::int IS NULL OR d.id = $1)
     ORDER BY d.name, s.last_name, s.first_name`,
    [dormId],
  );
  res.json({ students: result.rows });
}));

const assignSchema = z.object({
  dormId: z.number().int().positive().nullable(),
  bedNo: z.string().trim().max(20).default(""),
});

boardingRouter.put("/students/:studentId", allow("boarding", "write"), asyncRoute(async (req, res) => {
  const studentId = intParam(req.params.studentId);
  const parsed = assignSchema.safeParse(req.body);
  if (!studentId || !parsed.success) { res.status(400).json({ error: "Choose a student and a dorm." }); return; }
  if (parsed.data.dormId === null) {
    await pool.query("DELETE FROM student_boarding WHERE student_id = $1", [studentId]);
    res.json({ removed: true });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const dorm = await client.query("SELECT capacity FROM dorms WHERE id = $1 FOR UPDATE", [parsed.data.dormId]);
    if (!dorm.rows[0]) { await client.query("ROLLBACK"); res.status(400).json({ error: "Dorm does not exist." }); return; }
    const occupancy = await client.query(
      "SELECT COUNT(*)::int AS n, COALESCE(BOOL_OR(student_id = $2), FALSE) AS already FROM student_boarding WHERE dorm_id = $1",
      [parsed.data.dormId, studentId],
    );
    if (!occupancy.rows[0].already && occupancy.rows[0].n >= dorm.rows[0].capacity) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "That dorm is full." });
      return;
    }
    await client.query(
      `INSERT INTO student_boarding (student_id, dorm_id, bed_no) VALUES ($1,$2,$3)
       ON CONFLICT (student_id) DO UPDATE SET dorm_id = EXCLUDED.dorm_id, bed_no = EXCLUDED.bed_no`,
      [studentId, parsed.data.dormId, parsed.data.bedNo],
    );
    await client.query("COMMIT");
    res.json({ saved: true });
  } catch (error) {
    await client.query("ROLLBACK");
    if (pgCode(error) === "23503") { res.status(400).json({ error: "Student does not exist." }); return; }
    throw error;
  } finally {
    client.release();
  }
}));

const invoiceSchema = z.object({
  term: z.string().trim().min(1).max(20),
  year: z.number().int().min(2000).max(2100),
  dueDate: z.string().date(),
});

/** Bills the dorm's boarding fee to every boarder in it, once per term. */
boardingRouter.post("/dorms/:id/invoice", allow("fees", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  const parsed = invoiceSchema.safeParse(req.body);
  if (!id || !parsed.success) { res.status(400).json({ error: "Enter the term, year and due date." }); return; }
  const dorm = await pool.query("SELECT name, fee_cents FROM dorms WHERE id = $1", [id]);
  if (!dorm.rows[0]) { res.status(404).json({ error: "Dorm was not found." }); return; }
  if (dorm.rows[0].fee_cents <= 0) { res.status(400).json({ error: "Set a boarding fee on the dorm first." }); return; }
  const description = `Boarding - ${dorm.rows[0].name} - ${parsed.data.term} ${parsed.data.year}`;
  const result = await pool.query(
    `INSERT INTO invoices (student_id, description, amount_cents, due_date, category, term, year)
     SELECT sb.student_id, $2, $3, $4, 'boarding', $5, $6
     FROM student_boarding sb JOIN students s ON s.id = sb.student_id
     WHERE sb.dorm_id = $1 AND s.status = 'active'
       AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.student_id = sb.student_id AND i.description = $2)`,
    [id, description, dorm.rows[0].fee_cents, parsed.data.dueDate, parsed.data.term, parsed.data.year],
  );
  res.json({ created: result.rowCount ?? 0 });
}));
