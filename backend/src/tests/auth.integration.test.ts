import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { pool, closeDatabase } from "../config/db";
import { app } from "../app";
import { authenticate, requireRole } from "../middleware/auth";

const email = `auth-integration-${randomUUID()}@example.invalid`;
const password = "integration-password-123";
let createdUserId: string | undefined;

const protectedApp = express();
protectedApp.get("/operator", authenticate, requireRole(["OPERATOR", "ADMIN"]), (_req, res) => {
  res.status(200).json({ authorized: true });
});

describe("authentication against disposable PostgreSQL/PostGIS", () => {
  it("registers PUBLIC, authenticates, resolves live roles, and rejects deactivated users", async () => {
    const unauthenticated = await request(protectedApp).get("/operator");
    expect(unauthenticated.status).toBe(401);

    const elevatedRegistration = await request(app).post("/api/auth/register").send({
      email, password, role: "ADMIN",
    });
    expect(elevatedRegistration.status).toBe(400);

    const registration = await request(app).post("/api/auth/register").send({ email: ` ${email.toUpperCase()} `, password });
    expect(registration.status).toBe(201);
    expect(registration.body.user.role).toBe("PUBLIC");
    expect(registration.body.user.email).toBe(email);
    expect(registration.body.user).not.toHaveProperty("password_hash");
    createdUserId = registration.body.user.id;

    const duplicate = await request(app).post("/api/auth/register").send({ email, password });
    expect(duplicate.status).toBe(409);

    const wrongPassword = await request(app).post("/api/auth/login").send({ email, password: "incorrect-password-123" });
    expect(wrongPassword.status).toBe(401);

    const login = await request(app).post("/api/auth/login").send({ email, password });
    expect(login.status).toBe(200);
    expect(login.body.expiresIn).toBe(900);
    expect(typeof login.body.accessToken).toBe("string");
    const token = login.body.accessToken as string;

    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(createdUserId);
    expect(me.body.user.role).toBe("PUBLIC");

    const publicDenied = await request(protectedApp).get("/operator").set("Authorization", `Bearer ${token}`);
    expect(publicDenied.status).toBe(403);

    await pool.query("UPDATE users SET role = 'OPERATOR' WHERE id = $1", [createdUserId]);
    const promoted = await request(protectedApp).get("/operator").set("Authorization", `Bearer ${token}`);
    expect(promoted.status).toBe(200);

    await pool.query("UPDATE users SET is_active = FALSE WHERE id = $1", [createdUserId]);
    const deactivated = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(deactivated.status).toBe(401);
  }, 30000);
});

afterAll(async () => {
  if (createdUserId) {
    await pool.query("DELETE FROM users WHERE id = $1", [createdUserId]);
  }
  await closeDatabase();
});
