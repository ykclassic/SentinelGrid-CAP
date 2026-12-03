import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pool } from "../config/db";
import { authenticate, requireRole } from "../middleware/auth";
import { issueAccessToken } from "../services/authService";

vi.mock("../config/db", () => ({ pool: { query: vi.fn() } }));

const dbQuery = vi.mocked(pool.query);
const harness = express();
harness.get("/operator", authenticate, requireRole(["OPERATOR", "ADMIN"]), (_req, res) => {
  res.status(200).json({ authorized: true });
});

describe("JWT authentication and role authorization", () => {
  beforeEach(() => dbQuery.mockReset());

  it("rejects requests without a bearer token", async () => {
    const response = await request(harness).get("/operator");
    expect(response.status).toBe(401);
  });

  it("rejects a PUBLIC token on an OPERATOR route", async () => {
    dbQuery.mockResolvedValueOnce({
      rows: [{ id: "00000000-0000-4000-8000-000000000001", email: "public@example.invalid", role: "PUBLIC", is_active: true }],
      rowCount: 1,
      command: "SELECT",
      oid: 0,
      fields: [],
    });
    const token = issueAccessToken("00000000-0000-4000-8000-000000000001");
    const response = await request(harness).get("/operator").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(403);
  });

  it("allows an active OPERATOR using the current database role", async () => {
    dbQuery.mockResolvedValueOnce({
      rows: [{ id: "00000000-0000-4000-8000-000000000002", email: "operator@example.invalid", role: "OPERATOR", is_active: true }],
      rowCount: 1,
      command: "SELECT",
      oid: 0,
      fields: [],
    });
    const token = issueAccessToken("00000000-0000-4000-8000-000000000002");
    const response = await request(harness).get("/operator").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(200);
  });

  it("rejects a token for an inactive account", async () => {
    dbQuery.mockResolvedValueOnce({
      rows: [{ id: "00000000-0000-4000-8000-000000000003", email: "disabled@example.invalid", role: "OPERATOR", is_active: false }],
      rowCount: 1,
      command: "SELECT",
      oid: 0,
      fields: [],
    });
    const token = issueAccessToken("00000000-0000-4000-8000-000000000003");
    const response = await request(harness).get("/operator").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(401);
  });

  it("rejects a tampered token", async () => {
    const token = `${issueAccessToken("00000000-0000-4000-8000-000000000004")}tampered`;
    const response = await request(harness).get("/operator").set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(401);
    expect(dbQuery).not.toHaveBeenCalled();
  });
});
