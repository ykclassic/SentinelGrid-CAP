import express from "express";
import request from "supertest";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pool } from "../config/db";
import { env } from "../config/env";
import { app } from "../app";
import { authenticate, requireRole } from "../middleware/auth";
import { issueAccessToken } from "../services/authService";

const { mockQuery, mockConnect, mockClientQuery, mockRelease } = vi.hoisted(() => ({ mockQuery: vi.fn(), mockConnect: vi.fn(), mockClientQuery: vi.fn(), mockRelease: vi.fn() }));
vi.mock("../config/db", () => ({ pool: { query: mockQuery, connect: mockConnect } }));
const dbQuery = vi.mocked(pool.query);

const harness = express();
harness.get("/operator", authenticate, requireRole(["OPERATOR", "ADMIN"]), (_req, res) => {
  res.status(200).json({ authorized: true });
});

describe("JWT authentication and role authorization", () => {
  beforeEach(() => { dbQuery.mockReset(); mockClientQuery.mockReset(); mockConnect.mockReset().mockResolvedValue({ query: mockClientQuery, release: mockRelease } as never); });

  it("rejects requests without a bearer token", async () => {
    const response = await request(harness).get("/operator");
    expect(response.status).toBe(401);
  });

  it("rejects a PUBLIC token on an OPERATOR route", async () => {
    dbQuery.mockResolvedValueOnce({ rows: [{ id: "00000000-0000-4000-8000-000000000001", email: "public@example.invalid", role: "PUBLIC", is_active: true }], rowCount: 1 } as never);
    const token = issueAccessToken("00000000-0000-4000-8000-000000000001");
    const response = await request(harness).get("/operator").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(403);
  });

  it("allows an active OPERATOR using the current database role", async () => {
    dbQuery.mockResolvedValueOnce({ rows: [{ id: "00000000-0000-4000-8000-000000000002", email: "operator@example.invalid", role: "OPERATOR", is_active: true }], rowCount: 1 } as never);
    const token = issueAccessToken("00000000-0000-4000-8000-000000000002");
    const response = await request(harness).get("/operator").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(200);
  });

  it("rejects a token for an inactive account", async () => {
    dbQuery.mockResolvedValueOnce({ rows: [{ id: "00000000-0000-4000-8000-000000000003", email: "disabled@example.invalid", role: "OPERATOR", is_active: false }], rowCount: 1 } as never);
    const token = issueAccessToken("00000000-0000-4000-8000-000000000003");
    const response = await request(harness).get("/operator").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(401);
  });

  it("rejects a tampered token without querying the database", async () => {
    const token = `${issueAccessToken("00000000-0000-4000-8000-000000000004")}tampered`;
    const response = await request(harness).get("/operator").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(401);
    expect(dbQuery).not.toHaveBeenCalled();
  });
});

describe("Authentication HTTP routes", () => {
  beforeEach(() => { dbQuery.mockReset(); mockClientQuery.mockReset(); mockConnect.mockReset().mockResolvedValue({ query: mockClientQuery, release: mockRelease } as never); mockRelease.mockReset(); });

  it("rejects role elevation during public registration", async () => {
    const response = await request(app).post("/api/auth/register").send({
      email: "attacker@example.invalid",
      password: "a-long-password-123",
      role: "ADMIN",
    });
    expect(response.status).toBe(400);
    expect(dbQuery).not.toHaveBeenCalled();
  });

  it("creates only a PUBLIC account during registration", async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as never)
      .mockResolvedValueOnce({ rows: [{ id: "00000000-0000-4000-8000-000000000005", email: "new@example.invalid", role: "PUBLIC" }], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as never);
    const response = await request(app).post("/api/auth/register").send({
      email: " New@Example.Invalid ",
      password: "a-long-password-123",
    });
    expect(response.status).toBe(201);
    expect(response.body.user.role).toBe("PUBLIC");
    expect(mockClientQuery.mock.calls.length).toBe(4);
    expect(response.body.user).not.toHaveProperty("password_hash");
  });

  it("returns a signed 15-minute JWT after a valid OPERATOR login", async () => {
    const passwordHash = await bcrypt.hash("operator-password-123", 12);
    dbQuery
      .mockResolvedValueOnce({
        rows: [{ id: "00000000-0000-4000-8000-000000000006", email: "operator@example.invalid", role: "OPERATOR", password_hash: passwordHash, is_active: true }],
        rowCount: 1,
      } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never);
    const response = await request(app).post("/api/auth/login").send({
      email: " OPERATOR@example.invalid ",
      password: "operator-password-123",
    });
    expect(response.status).toBe(200);
    expect(response.body.tokenType).toBe("Bearer");
    expect(response.body.expiresIn).toBe(900);
    expect(response.body.user.role).toBe("OPERATOR");
    const claims = jwt.verify(response.body.accessToken, env.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    }) as jwt.JwtPayload;
    expect(claims.sub).toBe("00000000-0000-4000-8000-000000000006");
    expect(claims.exp! - claims.iat!).toBe(900);
  });

  it("returns a generic 401 for an incorrect password", async () => {
    const passwordHash = await bcrypt.hash("correct-password-123", 12);
    dbQuery
      .mockResolvedValueOnce({
        rows: [{ id: "00000000-0000-4000-8000-000000000007", email: "user@example.invalid", role: "PUBLIC", password_hash: passwordHash, is_active: true }],
        rowCount: 1,
      } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 1 } as never);
    const response = await request(app).post("/api/auth/login").send({
      email: "user@example.invalid",
      password: "incorrect-password-123",
    });
    expect(response.status).toBe(401);
    expect(response.body.error).toBe("Invalid email or password.");
    expect(response.body).not.toHaveProperty("accessToken");
  });
});


describe("HTTP security boundary behavior", () => {
  beforeEach(() => { dbQuery.mockReset(); mockClientQuery.mockReset(); mockConnect.mockReset().mockResolvedValue({ query: mockClientQuery, release: mockRelease } as never); mockRelease.mockReset(); });
  beforeEach(() => { dbQuery.mockReset(); mockClientQuery.mockReset(); mockConnect.mockReset().mockResolvedValue({ query: mockClientQuery, release: mockRelease } as never); mockRelease.mockReset(); });
  it("rejects login passwords exceeding bcrypt's 72-byte limit", async () => {
    const response = await request(app).post("/api/auth/login").send({
      email: "user@example.invalid",
      password: "é".repeat(37),
    });
    expect(response.status).toBe(400);
    expect(dbQuery).not.toHaveBeenCalled();
  });

  it("allows configured browser origins and rejects unconfigured origins", async () => {
    const allowed = await request(app).get("/health").set("Origin", "http://localhost:5173");
    expect(allowed.status).toBe(200);
    expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:5173");

    const denied = await request(app).get("/health").set("Origin", "https://attacker.example.invalid");
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ error: "Origin is not allowed." });
  });

  it("returns 413 for bodies above the configured JSON limit", async () => {
    const response = await request(app).post("/api/auth/login").send({
      email: "user@example.invalid",
      password: "a".repeat(101 * 1024),
    });
    expect(response.status).toBe(413);
    expect(response.body.error).toBe("Request body is too large.");
  });

  it("rate limits repeated login attempts", async () => {
    dbQuery.mockResolvedValue({ rows: [], rowCount: 0 } as never);
    const responses = await Promise.all(Array.from({ length: 12 }, () =>
      request(app).post("/api/auth/login").send({
        email: "rate-limit@example.invalid",
        password: "incorrect-password-123",
      }),
    ));
    expect(responses.some((response) => response.status === 429)).toBe(true);
  });

  it("returns 400 for malformed JSON without exposing parser details", async () => {
    const response = await request(app).post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send('{"email":');
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "Malformed JSON request body." });
  });
});
