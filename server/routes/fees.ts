import { Router } from "express";
import { z } from "zod";
import { asyncRoute, intParam, schoolName } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";
import { audit } from "../audit.js";

export const feesRouter = Router();

const CATEGORIES = ["tuition", "transport", "boarding", "lunch", "activity", "other"] as const;

/* ---------- Fee structures ---------- */
feesRouter.get("/fee-structures", allow("fees", "read"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT f.id, f.name, f.category, f.grade, f.term, f.year, f.amount_cents AS "amountCents",
            f.due_date AS "dueDate", COUNT(i.id)::int AS "invoiceCount"
     FROM fee_structures f LEFT JOIN invoices i ON i.structure_id = f.id
     GROUP BY f.id ORDER BY f.year DESC, f.term DESC, f.name`,
  );
  res.json({ structures: result.rows });
}));

const structureSchema = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.enum(CATEGORIES).default("tuition"),
  grade: z.string().trim().max(40).default(""),
  term: z.string().trim().min(1).max(20),
  year: z.number().int().min(2000).max(2100),
  amountCents: z.number().int().positive().max(100_000_000),
  dueDate: z.string().date(),
});

feesRouter.post("/fee-structures", allow("fees", "write"), asyncRoute(async (req, res) => {
  const parsed = structureSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a name, term, year, positive amount and due date." }); return; }
  const v = parsed.data;
  const result = await pool.query(
    `INSERT INTO fee_structures (name, category, grade, term, year, amount_cents, due_date)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [v.name, v.category, v.grade, v.term, v.year, v.amountCents, v.dueDate],
  );
  await audit(req, "create", "fee_structure", result.rows[0].id, `${v.name} ${v.term} ${v.year} amount ${v.amountCents / 100}`);
  res.status(201).json({ id: result.rows[0].id });
}));

/** Bills every matching active student once. Re-running it never double-bills. */
feesRouter.post("/fee-structures/:id/generate", allow("fees", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid fee structure." }); return; }
  const structure = await pool.query("SELECT * FROM fee_structures WHERE id = $1", [id]);
  const s = structure.rows[0];
  if (!s) { res.status(404).json({ error: "Fee structure was not found." }); return; }
  const result = await pool.query(
    `INSERT INTO invoices (student_id, description, amount_cents, due_date, category, structure_id, term, year)
     SELECT st.id, $2, $3, $4, $5, $1, $6, $7
     FROM students st
     WHERE st.status = 'active'
       AND ($8 = '' OR LOWER(st.grade) = LOWER($8))
       AND ($5 <> 'transport' OR EXISTS (SELECT 1 FROM student_transport x WHERE x.student_id = st.id))
       AND ($5 <> 'boarding' OR EXISTS (SELECT 1 FROM student_boarding x WHERE x.student_id = st.id))
     ON CONFLICT (structure_id, student_id) WHERE structure_id IS NOT NULL DO NOTHING`,
    [id, `${s.name} - ${s.term} ${s.year}`, s.amount_cents, s.due_date, s.category, s.term, s.year, s.grade],
  );
  await audit(req, "generate_invoices", "fee_structure", id, `${result.rowCount ?? 0} invoices created`);
  res.json({ created: result.rowCount ?? 0 });
}));

/* ---------- Invoices & payments ---------- */
const INVOICE_SELECT = `
  SELECT i.id, i.student_id AS "studentId", i.description, i.amount_cents AS "amountCents", i.due_date AS "dueDate",
         i.category, i.term, i.year, s.admission_no AS "admissionNo", s.first_name AS "firstName",
         s.last_name AS "lastName", s.class_name AS "className",
         COALESCE(SUM(p.amount_cents), 0)::float8 AS "paidCents"
  FROM invoices i JOIN students s ON s.id = i.student_id
  LEFT JOIN payments p ON p.invoice_id = i.id`;

feesRouter.get("/invoices", allow("fees", "read"), asyncRoute(async (req, res) => {
  const studentId = intParam(req.query.studentId);
  const category = String(req.query.category ?? "");
  const term = String(req.query.term ?? "");
  const result = await pool.query(
    `${INVOICE_SELECT}
     WHERE ($1::int IS NULL OR i.student_id = $1) AND ($2 = '' OR i.category = $2) AND ($3 = '' OR i.term = $3)
     GROUP BY i.id, s.id ORDER BY i.due_date DESC, i.id DESC LIMIT 500`,
    [studentId, category, term],
  );
  res.json({ invoices: result.rows });
}));

const invoiceSchema = z.object({
  studentId: z.number().int().positive(),
  description: z.string().trim().min(1).max(120),
  amountCents: z.number().int().positive().max(100_000_000),
  dueDate: z.string().date(),
  category: z.enum(CATEGORIES).default("other"),
  term: z.string().trim().max(20).default(""),
});

feesRouter.post("/invoices", allow("fees", "write"), asyncRoute(async (req, res) => {
  const parsed = invoiceSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a student, description, positive amount, and due date." }); return; }
  const v = parsed.data;
  const result = await pool.query(
    `INSERT INTO invoices (student_id, description, amount_cents, due_date, category, term)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [v.studentId, v.description, v.amountCents, v.dueDate, v.category, v.term],
  );
  await audit(req, "create", "invoice", result.rows[0].id, `${v.description} amount ${v.amountCents / 100}`);
  res.status(201).json({ id: result.rows[0].id });
}));

const paymentSchema = z.object({
  amountCents: z.number().int().positive(),
  reference: z.string().trim().max(80).default(""),
  method: z.enum(["cash", "mpesa", "bank", "cheque", "other"]).default("cash"),
});

feesRouter.post("/invoices/:id/payments", allow("fees", "write"), asyncRoute(async (req, res) => {
  const invoiceId = intParam(req.params.id);
  const parsed = paymentSchema.safeParse(req.body);
  if (!invoiceId || !parsed.success) { res.status(400).json({ error: "Payment details are invalid." }); return; }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const invoice = await client.query("SELECT amount_cents FROM invoices WHERE id = $1 FOR UPDATE", [invoiceId]);
    if (invoice.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Invoice was not found." });
      return;
    }
    const paid = await client.query("SELECT COALESCE(SUM(amount_cents), 0)::int AS total FROM payments WHERE invoice_id = $1", [invoiceId]);
    const remaining = invoice.rows[0].amount_cents - paid.rows[0].total;
    if (parsed.data.amountCents > remaining) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: "Payment exceeds the remaining invoice balance." });
      return;
    }
    const inserted = await client.query(
      `INSERT INTO payments (invoice_id, amount_cents, reference, method, received_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, receipt_no AS "receiptNo"`,
      [invoiceId, parsed.data.amountCents, parsed.data.reference, parsed.data.method, req.user!.id],
    );
    await client.query("COMMIT");
    await audit(req, "payment", "invoice", invoiceId, `${inserted.rows[0].receiptNo} amount ${parsed.data.amountCents / 100} via ${parsed.data.method}`);
    res.status(201).json({
      remainingCents: remaining - parsed.data.amountCents,
      paymentId: inserted.rows[0].id,
      receiptNo: inserted.rows[0].receiptNo,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

feesRouter.get("/payments", allow("fees", "read"), asyncRoute(async (req, res) => {
  const from = z.string().date().safeParse(req.query.from);
  const to = z.string().date().safeParse(req.query.to);
  const result = await pool.query(
    `SELECT p.id, p.receipt_no AS "receiptNo", p.amount_cents AS "amountCents", p.paid_on AS "paidOn",
            p.method, p.reference, s.admission_no AS "admissionNo", s.first_name AS "firstName",
            s.last_name AS "lastName", i.description, u.full_name AS "receivedBy"
     FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN students s ON s.id = i.student_id
     JOIN users u ON u.id = p.received_by
     WHERE ($1::date IS NULL OR p.paid_on >= $1) AND ($2::date IS NULL OR p.paid_on <= $2)
     ORDER BY p.paid_on DESC, p.id DESC LIMIT 300`,
    [from.success ? from.data : null, to.success ? to.data : null],
  );
  res.json({ payments: result.rows });
}));

feesRouter.get("/payments/:id/receipt", allow("fees", "read"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid payment." }); return; }
  const result = await pool.query(
    `SELECT p.id, p.receipt_no AS "receiptNo", p.amount_cents AS "amountCents", p.paid_on AS "paidOn",
            p.method, p.reference, i.id AS "invoiceId", i.description, i.amount_cents AS "invoiceCents",
            s.id AS "studentId", s.admission_no AS "admissionNo", s.first_name AS "firstName",
            s.last_name AS "lastName", s.class_name AS "className", s.guardian_name AS "guardianName",
            u.full_name AS "receivedBy",
            (SELECT COALESCE(SUM(x.amount_cents), 0)::float8 FROM payments x WHERE x.invoice_id = i.id) AS "invoicePaidCents"
     FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN students s ON s.id = i.student_id
     JOIN users u ON u.id = p.received_by WHERE p.id = $1`,
    [id],
  );
  const r = result.rows[0];
  if (!r) { res.status(404).json({ error: "Receipt was not found." }); return; }
  const balance = await pool.query(
    `SELECT COALESCE(SUM(GREATEST(i.amount_cents - COALESCE(p.paid, 0), 0)), 0)::float8 AS balance
     FROM invoices i LEFT JOIN (SELECT invoice_id, SUM(amount_cents) AS paid FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
     WHERE i.student_id = $1`, [r.studentId]);
  res.json({
    receipt: { ...r, school: schoolName(), invoiceBalanceCents: r.invoiceCents - r.invoicePaidCents, studentBalanceCents: balance.rows[0].balance },
  });
}));

/* ---------- Balances & arrears ---------- */
export const BALANCES_SQL = `
  WITH inv AS (
    SELECT i.id, i.student_id, i.amount_cents, i.due_date, COALESCE(p.total, 0) AS paid
    FROM invoices i
    LEFT JOIN (SELECT invoice_id, SUM(amount_cents) AS total FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
  )
  SELECT s.id AS "studentId", s.admission_no AS "admissionNo", s.first_name AS "firstName", s.last_name AS "lastName",
         s.class_name AS "className", s.class_id AS "classId", s.guardian_name AS "guardianName", s.guardian_phone AS "guardianPhone",
         COALESCE(SUM(inv.amount_cents), 0)::float8 AS "billedCents",
         COALESCE(SUM(inv.paid), 0)::float8 AS "paidCents",
         COALESCE(SUM(GREATEST(inv.amount_cents - inv.paid, 0)), 0)::float8 AS "balanceCents",
         COALESCE(SUM(CASE WHEN inv.due_date < CURRENT_DATE THEN GREATEST(inv.amount_cents - inv.paid, 0) ELSE 0 END), 0)::float8 AS "arrearsCents"
  FROM students s LEFT JOIN inv ON inv.student_id = s.id
  WHERE s.status = 'active' AND ($1::int IS NULL OR s.class_id = $1)
  GROUP BY s.id`;

feesRouter.get("/fees/balances", allow("fees", "read"), asyncRoute(async (req, res) => {
  const classId = intParam(req.query.classId);
  const onlyArrears = req.query.arrears === "1";
  const result = await pool.query(
    `SELECT * FROM (${BALANCES_SQL}) b WHERE ($2::boolean = FALSE OR b."arrearsCents" > 0)
     ORDER BY b."arrearsCents" DESC, b."balanceCents" DESC, b."lastName" LIMIT 500`,
    [classId, onlyArrears],
  );
  res.json({ balances: result.rows });
}));
