import type { NextFunction, Request, Response } from "express";
import { pool } from "../config/db";
import { verifyAccessToken } from "../services/authService";

export type UserRole = "PUBLIC" | "OPERATOR" | "ADMIN";
export interface AuthenticatedUser { id: string; email: string; role: UserRole; }

declare global {
  namespace Express {
    interface Request { auth?: AuthenticatedUser; }
  }
}
const validRoles = new Set<UserRole>(["PUBLIC", "OPERATOR", "ADMIN"]);

export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authorization = req.header("authorization");
  if (!authorization || !authorization.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  const token = authorization.slice(7).trim();
  if (!token || token.length > 4096) {
    res.status(401).json({ error: "Invalid or expired access token." });
    return;
  }

  let subject: string;
  try {
    subject = verifyAccessToken(token).sub;
  } catch {
    res.status(401).json({ error: "Invalid or expired access token." });
    return;
  }

  try {
    const result = await pool.query<{ id: string; email: string; role: string; is_active: boolean }>(
      "SELECT id, email, role, is_active FROM users WHERE id = $1 LIMIT 1", [subject],
    );
    const user = result.rows[0];
    if (!user || !user.is_active || !validRoles.has(user.role as UserRole)) {
      res.status(401).json({ error: "Invalid or expired access token." });
      return;
    }
    req.auth = { id: user.id, email: user.email, role: user.role as UserRole };
    next();
  } catch (error) {
    next(error);
  }
}

export function requireRole(allowedRoles: readonly UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) { res.status(401).json({ error: "Authentication required." }); return; }
    if (!allowedRoles.includes(req.auth.role)) { res.status(403).json({ error: "Insufficient permissions." }); return; }
    next();
  };
}
