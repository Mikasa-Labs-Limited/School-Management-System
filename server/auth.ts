import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { pool } from "./db.js";

export type Role = "admin" | "principal" | "teacher" | "finance" | "parent";
export const ROLES: Role[] = ["admin", "principal", "teacher", "finance", "parent"];
export type AuthUser = { id: number; email: string; name: string; role: Role };
export type AuthRequest = Request & { user?: AuthUser };

function secret() {
  const value = process.env.JWT_SECRET;
  if (!value || value.length < 32) throw new Error("JWT_SECRET must be configured with at least 32 characters.");
  return value;
}

export function signToken(profile: AuthUser) {
  return jwt.sign(profile, secret(), { expiresIn: "8h", issuer: "mikasa-school" });
}

/**
 * Verifies the token, then re-reads the account so a deactivated user or a changed
 * role takes effect immediately instead of waiting for the token to expire.
 */
export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  try {
    const claims = jwt.verify(token, secret()) as jwt.JwtPayload & { id: number };
    const result = await pool.query(
      "SELECT id, email, full_name, role, active FROM users WHERE id = $1",
      [claims.id],
    );
    const row = result.rows[0];
    if (!row || !row.active) {
      res.status(401).json({ error: "Session is invalid or expired. Please sign in again." });
      return;
    }
    req.user = { id: row.id, email: row.email, name: row.full_name, role: row.role as Role };
    next();
  } catch {
    res.status(401).json({ error: "Session is invalid or expired. Please sign in again." });
  }
}

export const asyncRoute = (handler: (req: AuthRequest, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req as AuthRequest, res)).catch(next);
  };

export function pgCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : undefined;
}

export function intParam(value: unknown): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function optionalInt(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  return intParam(value);
}

export const schoolName = () => process.env.SCHOOL_NAME || "School";

/** For PATCH routes: keep only the fields the client actually sent, so schema defaults never overwrite data. */
export function onlyProvided<T extends object>(body: unknown, data: T): Partial<T> {
  const sent = typeof body === "object" && body !== null ? body : {};
  return Object.fromEntries(Object.entries(data).filter(([key]) => Object.prototype.hasOwnProperty.call(sent, key))) as Partial<T>;
}
