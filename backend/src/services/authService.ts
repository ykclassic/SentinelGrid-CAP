import jwt from "jsonwebtoken";
import { env } from "../config/env";

export interface AccessTokenClaims { sub: string; }

export function issueAccessToken(userId: string): string {
  if (Buffer.byteLength(env.JWT_SECRET, "utf8") < 32) throw new Error("JWT signing secret is not configured securely.");
  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: "HS256",
    subject: userId,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    expiresIn: "15m",
  });
}

export function verifyAccessToken(token: string): AccessTokenClaims {
  const decoded = jwt.verify(token, env.JWT_SECRET, {
    algorithms: ["HS256"],
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  });
  if (typeof decoded === "string" || typeof decoded.sub !== "string" || decoded.sub.length === 0) {
    throw new Error("Invalid access token subject.");
  }
  return { sub: decoded.sub };
}
