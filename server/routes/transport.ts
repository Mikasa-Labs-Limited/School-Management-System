import { Router } from "express";
import { z } from "zod";
import { asyncRoute, intParam, onlyProvided, pgCode } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";

export const transportRouter = Router();

transportRouter.get("/routes", allow("transport", "read"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT r.id, r.name, r.description, r.vehicle_reg AS "vehicleReg", r.driver_name AS "driverName",
            r.driver_phone AS "driverPhone", r.fee_cents AS "feeCents", COUNT(st.student_id)::int AS "studentCount"
     FROM transport_routes r LEFT JOIN student_transport st ON st.route_id = r.id
     GROUP BY r.id ORDER BY r.name`,
  );
  res.json({ routes: result.rows });
}));

const routeSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(200).default(""),
  vehicleReg: z.string().trim().max(20).default(""),
  driverName: z.string().trim().max(80).default(""),
  driverPhone: z.string().trim().max(30).default(""),
  feeCents: z.number().int().min(0).max(100_000_000).default(0),
});

transportRouter.post("/routes", allow("transport", "write"), asyncRoute(async (req, res) => {
  const parsed = routeSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a route name and a valid fee." }); return; }
  const v = parsed.data;
  try {
    const result = await pool.query(
      `INSERT INTO transport_routes (name, description, vehicle_reg, driver_name, driver_phone, fee_cents)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [v.name, v.description, v.vehicleReg, v.driverName, v.driverPhone, v.feeCents],
    );
    res.status(201).json({ id: result.rows[0].id });
  } catch (error) {
    if (pgCode(error) === "23505") { res.status(409).json({ error: "A route with that name already exists." }); return; }
    throw error;
  }
}));

transportRouter.patch("/routes/:id", allow("transport", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  const parsed = routeSchema.partial().safeParse(req.body);
  if (!id || !parsed.success) { res.status(400).json({ error: "Route details are invalid." }); return; }
  const v = onlyProvided(req.body, parsed.data);
  const result = await pool.query(
    `UPDATE transport_routes SET name = COALESCE($2, name), description = COALESCE($3, description),
       vehicle_reg = COALESCE($4, vehicle_reg), driver_name = COALESCE($5, driver_name),
       driver_phone = COALESCE($6, driver_phone), fee_cents = COALESCE($7, fee_cents) WHERE id = $1`,
    [id, v.name ?? null, v.description ?? null, v.vehicleReg ?? null, v.driverName ?? null, v.driverPhone ?? null, v.feeCents ?? null],
  );
  if (!result.rowCount) { res.status(404).json({ error: "Route was not found." }); return; }
  res.json({ saved: true });
}));

transportRouter.get("/students", allow("transport", "read"), asyncRoute(async (req, res) => {
  const routeId = intParam(req.query.routeId);
  const result = await pool.query(
    `SELECT s.id AS "studentId", s.admission_no AS "admissionNo", s.first_name AS "firstName", s.last_name AS "lastName",
            s.class_name AS "className", r.id AS "routeId", r.name AS route, st.pickup_point AS "pickupPoint",
            r.fee_cents AS "feeCents"
     FROM student_transport st JOIN students s ON s.id = st.student_id JOIN transport_routes r ON r.id = st.route_id
     WHERE s.status = 'active' AND ($1::int IS NULL OR r.id = $1)
     ORDER BY r.name, s.last_name, s.first_name`,
    [routeId],
  );
  res.json({ students: result.rows });
}));

const assignSchema = z.object({
  routeId: z.number().int().positive().nullable(),
  pickupPoint: z.string().trim().max(120).default(""),
});

transportRouter.put("/students/:studentId", allow("transport", "write"), asyncRoute(async (req, res) => {
  const studentId = intParam(req.params.studentId);
  const parsed = assignSchema.safeParse(req.body);
  if (!studentId || !parsed.success) { res.status(400).json({ error: "Choose a student and a route." }); return; }
  if (parsed.data.routeId === null) {
    await pool.query("DELETE FROM student_transport WHERE student_id = $1", [studentId]);
    res.json({ removed: true });
    return;
  }
  try {
    await pool.query(
      `INSERT INTO student_transport (student_id, route_id, pickup_point) VALUES ($1,$2,$3)
       ON CONFLICT (student_id) DO UPDATE SET route_id = EXCLUDED.route_id, pickup_point = EXCLUDED.pickup_point`,
      [studentId, parsed.data.routeId, parsed.data.pickupPoint],
    );
    res.json({ saved: true });
  } catch (error) {
    if (pgCode(error) === "23503") { res.status(400).json({ error: "Student or route does not exist." }); return; }
    throw error;
  }
}));

const invoiceSchema = z.object({
  term: z.string().trim().min(1).max(20),
  year: z.number().int().min(2000).max(2100),
  dueDate: z.string().date(),
});

/** Bills the route's transport fee to every student on it, once per term. */
transportRouter.post("/routes/:id/invoice", allow("fees", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  const parsed = invoiceSchema.safeParse(req.body);
  if (!id || !parsed.success) { res.status(400).json({ error: "Enter the term, year and due date." }); return; }
  const route = await pool.query("SELECT name, fee_cents FROM transport_routes WHERE id = $1", [id]);
  if (!route.rows[0]) { res.status(404).json({ error: "Route was not found." }); return; }
  if (route.rows[0].fee_cents <= 0) { res.status(400).json({ error: "Set a transport fee on the route first." }); return; }
  const description = `Transport - ${route.rows[0].name} - ${parsed.data.term} ${parsed.data.year}`;
  const result = await pool.query(
    `INSERT INTO invoices (student_id, description, amount_cents, due_date, category, term, year)
     SELECT st.student_id, $2, $3, $4, 'transport', $5, $6
     FROM student_transport st JOIN students s ON s.id = st.student_id
     WHERE st.route_id = $1 AND s.status = 'active'
       AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.student_id = st.student_id AND i.description = $2)`,
    [id, description, route.rows[0].fee_cents, parsed.data.dueDate, parsed.data.term, parsed.data.year],
  );
  res.json({ created: result.rowCount ?? 0 });
}));
