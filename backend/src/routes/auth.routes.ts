import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { PoolClient } from "pg";
import { pool } from "../config/db";
import { authenticate } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { issueAccessToken } from "../services/authService";

const router = Router();
const DUMMY_BCRYPT_HASH = bcrypt.hashSync("sentinelgrid-dummy-password", 12);
const passwordSchema = z.string().min(12).refine((value) => Buffer.byteLength(value, "utf8") <= 72, "Password must not exceed 72 UTF-8 bytes.");
const registerSchema = z.object({ email: z.string().trim().email().max(254), password: passwordSchema }).strict();
const loginSchema = z.object({ email: z.string().trim().email().max(254), password: z.string().min(1).refine((value) => Buffer.byteLength(value, "utf8") <= 72, "Password must not exceed 72 UTF-8 bytes.") }).strict();

type UserRow = { id: string; email: string; role: "PUBLIC" | "OPERATOR" | "ADMIN"; password_hash: string; is_active: boolean };

async function writeAuthAudit(action: "LOGIN_SUCCESS" | "LOGIN_FAILURE" | "REGISTER_SUCCESS", actorId: string | null, req: import("express").Request, executor: Pick<PoolClient, "query"> = pool): Promise<void> {
  await executor.query(
    "INSERT INTO audit_logs (actor_user_id, action, entity_type, ip_address, user_agent, details) VALUES ($1, $2, 'user', $3, $4, '{}'::jsonb)",
    [actorId, action, req.ip, req.get("user-agent")?.slice(0, 512) ?? null],
  );
}

router.post("/register", validateBody(registerSchema), async (req, res, next) => {
  const email = String(req.body.email).toLowerCase();
  const password = String(req.body.password);
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    const passwordHash = await bcrypt.hash(password, 12);
    await client.query("BEGIN");
    const result = await client.query<{ id: string; email: string; role: "PUBLIC" }>(
      "INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'PUBLIC') RETURNING id, email, role",
      [email, passwordHash],
    );
    const user = result.rows[0];
    if (!user) throw new Error("Unable to create account.");
    await writeAuthAudit("REGISTER_SUCCESS", user.id, req, client);
    await client.query("COMMIT");
    res.status(201).json({ user });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => undefined);
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      res.status(409).json({ error: "An account with this email already exists." }); return;
    }
    next(error);
  } finally {
    client?.release();
  }
});

router.post("/login", validateBody(loginSchema), async (req, res, next) => {
  const email = String(req.body.email).toLowerCase();
  const password = String(req.body.password);
  try {
    const result = await pool.query<UserRow>("SELECT id, email, role, password_hash, is_active FROM users WHERE email = $1 LIMIT 1", [email]);
    const user = result.rows[0];
    const passwordMatches = await bcrypt.compare(password, user?.password_hash ?? DUMMY_BCRYPT_HASH);
    if (!user || !user.is_active || !passwordMatches) {
      await writeAuthAudit("LOGIN_FAILURE", null, req);
      res.status(401).json({ error: "Invalid email or password." }); return;
    }
    await writeAuthAudit("LOGIN_SUCCESS", user.id, req);
    const accessToken = issueAccessToken(user.id);
    res.status(200).json({ accessToken, tokenType: "Bearer", expiresIn: 900, user: { id: user.id, email: user.email, role: user.role } });
  } catch (error) { next(error); }
});

router.get("/me", authenticate, async (req, res, next) => {
  try {
    const result = await pool.query<{ id: string; email: string; role: "PUBLIC" | "OPERATOR" | "ADMIN"; created_at: Date }>(
      "SELECT id, email, role, created_at FROM users WHERE id = $1 AND is_active = TRUE LIMIT 1", [req.auth?.id],
    );
    const user = result.rows[0];
    if (!user) { res.status(401).json({ error: "Authentication required." }); return; }
    res.status(200).json({ user });
  } catch (error) { next(error); }
});
export default router;
