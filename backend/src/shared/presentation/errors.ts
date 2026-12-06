import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";

/** Error with an HTTP status and a stable machine-readable code, safe to return to clients. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export interface ErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError(404, "NOT_FOUND", `Route ${req.method} ${req.path} not found`));
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  let status = 500;
  let body: ErrorBody = { error: { code: "INTERNAL_ERROR", message: "Internal server error" } };

  if (err instanceof AppError) {
    status = err.status;
    body = { error: { code: err.code, message: err.message, details: err.details } };
  } else if (err instanceof ZodError) {
    status = 400;
    body = {
      error: {
        code: "VALIDATION_ERROR",
        message: "Request validation failed",
        details: err.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      },
    };
  } else if (err instanceof SyntaxError && "body" in err) {
    // Malformed JSON rejected by express.json()
    status = 400;
    body = { error: { code: "MALFORMED_JSON", message: "Request body is not valid JSON" } };
  } else {
    console.error("Unhandled error:", err);
  }

  res.status(status).json(body);
};
