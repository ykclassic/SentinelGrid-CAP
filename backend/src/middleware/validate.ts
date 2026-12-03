import type { NextFunction, Request, Response } from "express";
import type { ZodTypeAny } from "zod";

export function validateBody(schema: ZodTypeAny) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body.", issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) });
      return;
    }
    req.body = parsed.data;
    next();
  };
}
