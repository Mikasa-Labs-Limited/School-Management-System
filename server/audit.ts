import { pool } from "./db.js";
import type { AuthRequest } from "./auth.js";

/** Append-only activity trail (the table rejects UPDATE and DELETE). Never blocks the main action. */
export async function audit(req: AuthRequest, action: string, entity: string, entityId: number | null, detail = "") {
  try {
    await pool.query(
      "INSERT INTO audit_log (user_id, user_name, action, entity, entity_id, detail, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [req.user?.id ?? null, req.user?.name ?? "", action, entity, entityId, detail.slice(0, 500), req.ip ?? ""],
    );
  } catch (error) {
    console.error("Audit log write failed:", error);
  }
}
