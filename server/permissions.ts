import type { NextFunction, Response } from "express";
import type { AuthRequest, Role } from "./auth.js";

export type Level = "read" | "write";
export type ModuleKey =
  | "dashboard" | "students" | "fees" | "attendance" | "exams" | "staff" | "classes"
  | "transport" | "boarding" | "library" | "communication" | "reports" | "users" | "portal";

/**
 * Single source of truth for who can do what. The API enforces it and the web app
 * reads it (GET /api/permissions) to decide which menu items and buttons to show.
 * Teachers are further limited inside exams (only their assigned class + subject).
 */
export const PERMISSIONS: Record<ModuleKey, Record<Level, Role[]>> = {
  dashboard:     { read: ["admin", "principal"], write: [] },
  students:      { read: ["admin", "principal", "teacher", "finance"], write: ["admin", "principal"] },
  fees:          { read: ["admin", "principal", "finance"], write: ["admin", "finance"] },
  attendance:    { read: ["admin", "principal", "teacher"], write: ["admin", "principal", "teacher"] },
  exams:         { read: ["admin", "principal", "teacher"], write: ["admin", "principal", "teacher"] },
  staff:         { read: ["admin", "principal", "teacher"], write: ["admin", "principal"] },
  classes:       { read: ["admin", "principal", "teacher", "finance"], write: ["admin", "principal"] },
  transport:     { read: ["admin", "principal", "finance"], write: ["admin", "principal"] },
  boarding:      { read: ["admin", "principal", "finance"], write: ["admin", "principal"] },
  library:       { read: ["admin", "principal", "teacher"], write: ["admin", "principal", "teacher"] },
  communication: { read: ["admin", "principal", "finance"], write: ["admin", "principal", "finance"] },
  reports:       { read: ["admin", "principal", "teacher", "finance"], write: [] },
  users:         { read: ["admin"], write: ["admin"] },
  portal:        { read: ["parent"], write: ["parent"] },
};

export function allow(module: ModuleKey, level: Level) {
  const roles = PERMISSIONS[module][level];
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ error: "You do not have permission to perform this action." });
      return;
    }
    next();
  };
}
