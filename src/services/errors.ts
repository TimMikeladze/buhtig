export type ServiceErrorCode = "invalid" | "conflict" | "not_found" | "unauthorized" | "forbidden";

/** Domain failure with a stable code; the API layer maps it to an HTTP status. */
export class ServiceError extends Error {
  constructor(
    public code: ServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

export const STATUS_BY_CODE: Record<ServiceErrorCode, 400 | 401 | 403 | 404 | 409> = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
};
