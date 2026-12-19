import { AgentError } from "hibo";

export type ErrorCode =
  | "invalid_request"
  | "unauthorized"
  | "not_found"
  | "method_not_allowed"
  | "busy"
  | "idempotency_conflict"
  | "payload_too_large"
  | "internal"
  | "host_unavailable"
  | "provider_unavailable"
  | "timeout";

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "AppError";
  }

  static invalidRequest(message: string): AppError {
    return new AppError("invalid_request", 400, message);
  }

  static unauthorized(message = "unauthorized"): AppError {
    return new AppError("unauthorized", 401, message);
  }

  static notFound(message: string): AppError {
    return new AppError("not_found", 404, message);
  }

  static methodNotAllowed(message: string): AppError {
    return new AppError("method_not_allowed", 405, message);
  }

  static busy(message: string): AppError {
    return new AppError("busy", 409, message, true);
  }

  static payloadTooLarge(message: string): AppError {
    return new AppError("payload_too_large", 413, message);
  }

  static internal(message: string): AppError {
    return new AppError("internal", 500, message);
  }

  static hostUnavailable(message: string): AppError {
    return new AppError("host_unavailable", 503, message, true);
  }

  static providerUnavailable(message: string): AppError {
    return new AppError("provider_unavailable", 502, message, true);
  }

  static timeout(message: string): AppError {
    return new AppError("timeout", 504, message, true);
  }
}

function isNetworkError(error: unknown): boolean {
  if (!(error instanceof TypeError)) return false;
  const cause = (error as { cause?: { code?: unknown } }).cause;
  if (cause && typeof cause === "object" && typeof (cause as { code?: unknown }).code === "string") {
    return true;
  }
  return /fetch failed|ECONNREFUSED|ECONNRESET|socket/i.test(error.message);
}

export function mapHiboCode(code: string, message: string, retryable = false): AppError {
  switch (code) {
    case "not_found":
      return AppError.notFound(message);
    case "invalid_argument":
      return AppError.invalidRequest(message);
    case "busy":
      return AppError.busy(message);
    case "idempotency_conflict":
      return new AppError("idempotency_conflict", 409, message);
    case "payload_too_large":
      return AppError.payloadTooLarge(message);
    case "host_unavailable":
      return AppError.hostUnavailable(message);
    case "timeout":
      return AppError.timeout(message);
    case "unauthorized":
      return AppError.internal(`hibo Host 鉴权失败: ${message}`);
    default:
      return new AppError("internal", 500, message, retryable);
  }
}

export function mapHiboError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof AgentError) {
    return mapHiboCode(error.code, error.message || error.code, error.retryable);
  }
  if (isNetworkError(error)) {
    const message = error instanceof Error ? error.message : String(error);
    return AppError.hostUnavailable(`hibo Host 连接失败: ${message}`);
  }
  const message = error instanceof Error ? error.message : String(error);
  return AppError.internal(message);
}
