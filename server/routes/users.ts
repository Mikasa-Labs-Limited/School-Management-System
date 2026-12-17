import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { asyncRoute, intParam, pgCode, ROLES } from "../auth.js";
import { pool } from "../db.js";
import { allow, PERMISSIONS } from "../permissions.js";
import { audit } from "../audit.js";

export const usersRouter = Router();

usersRouter.get("/permissions", asyncRoute(async (req, res) => {
  res.json({ role: req.user!.role, permissions: PERMISSIONS });
}));

usersRouter.get("/users", allow("users", "read"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT u.id, u.email, u.full_name AS "fullName", u.role, u.active, u.created_at AS "createdAt",
            COALESCE((SELECT json_agg(json_build_object('id', s.id, 'name', s.first_name || ' ' || s.last_name,
                      'admissionNo', s.admission_no) ORDER BY s.first_name)
                      FROM parent_students ps JOIN students s ON s.id = ps.student_id WHERE ps.user_id = u.id), '[]'::json) AS children
     FROM users u ORDER BY u.active DESC, u.role, u.full_name`,
  );
  res.json({ users: result.rows });
}));

const admissionList = z.array(z.string().trim().min(1).max(30)).max(20);

/** Replaces a parent's linked children using admission numbers. Returns unknown numbers. */
async function linkChildren(userId: number, admissionNos: string[]) {
  const found = await pool.query("SELECT id, admission_no FROM students WHERE admission_no = ANY($1::text[])", [admissionNos]);
  const known = new Set(found.rows.map((r) => r.admission_no as string));
  const missing = admissionNos.filter((n) => !known.has(n));
  await pool.query("DELETE FROM parent_students WHERE user_id = $1", [userId]);
  for (const row of found.rows) {
    await pool.query("INSERT INTO parent_students (user_id, student_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [userId, row.id]);
  }
  return missing;
}

const createSchema = z.object({
  email: z.string().email().max(254),
  fullName: z.string().trim().min(1).max(120),
  role: z.enum(["admin", "principal", "teacher", "finance", "parent"]),
  password: z.string().min(10).max(200),
  admissionNos: admissionList.default([]),
});

usersRouter.post("/users", allow("users", "write"), asyncRoute(async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a valid email, a name, a role and a password of at least 10 characters." }); return; }
  const v = parsed.data;
  try {
    const hash = await bcrypt.hash(v.password, 12);
    const created = await pool.query(
      "INSERT INTO users (email, password_hash, full_name, role) VALUES ($1,$2,$3,$4) RETURNING id",
      [v.email.toLowerCase(), hash, v.fullName, v.role],
    );
    const missing = v.role === "parent" ? await linkChildren(created.rows[0].id, v.admissionNos) : [];
    await audit(req, "create", "user", created.rows[0].id, `${v.email} as ${v.role}`);
    res.status(201).json({ id: created.rows[0].id, unknownAdmissionNos: missing });
  } catch (error) {
    if (pgCode(error) === "23505") { res.status(409).json({ error: "An account with that email already exists." }); return; }
    throw error;
  }
}));

const patchSchema = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  role: z.enum(["admin", "principal", "teacher", "finance", "parent"]).optional(),
  active: z.boolean().optional(),
  password: z.string().min(10).max(200).optional(),
  admissionNos: admissionList.optional(),
});

usersRouter.patch("/users/:id", allow("users", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  const parsed = patchSchema.safeParse(req.body);
  if (!id || !parsed.success) { res.status(400).json({ error: "Account details are invalid. Passwords need 10+ characters." }); return; }
  const v = parsed.data;
  if (id === req.user!.id && (v.active === false || (v.role && v.role !== req.user!.role))) {
    res.status(400).json({ error: "You cannot deactivate your own account or change your own role." });
    return;
  }
  if (v.role && !ROLES.includes(v.role)) { res.status(400).json({ error: "Unknown role." }); return; }
  const hash = v.password ? await bcrypt.hash(v.password, 12) : null;
  const result = await pool.query(
    `UPDATE users SET full_name = COALESCE($2, full_name), role = COALESCE($3, role),
                      active = COALESCE($4, active), password_hash = COALESCE($5, password_hash)
     WHERE id = $1 RETURNING role`,
    [id, v.fullName ?? null, v.role ?? null, v.active ?? null, hash],
  );
  if (!result.rowCount) { res.status(404).json({ error: "Account was not found." }); return; }
  let missing: string[] = [];
  if (v.admissionNos && result.rows[0].role === "parent") missing = await linkChildren(id, v.admissionNos);
  await audit(req, "update", "user", id, [v.role && `role=${v.role}`, v.active !== undefined && `active=${v.active}`, v.password && "password reset", v.fullName && "name"].filter(Boolean).join(", "));
  res.json({ saved: true, unknownAdmissionNos: missing });
}));

usersRouter.get("/audit-log", allow("users", "read"), asyncRoute(async (_req, res) => {
  const result = await pool.query(
    `SELECT id, user_name AS "userName", action, entity, entity_id AS "entityId", detail, ip, created_at AS "createdAt"
     FROM audit_log ORDER BY id DESC LIMIT 200`);
  res.json({ entries: result.rows });
}));
