export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown): ApiError =>
  new ApiError(400, 'bad_request', message, details);

export const unauthorized = (message = '请先登录'): ApiError =>
  new ApiError(401, 'unauthorized', message);

export const forbidden = (message = '没有权限执行该操作'): ApiError =>
  new ApiError(403, 'forbidden', message);

export const notFound = (message = '对象不存在'): ApiError => new ApiError(404, 'not_found', message);

export const conflict = (message: string, details?: unknown): ApiError =>
  new ApiError(409, 'conflict', message, details);

export const payloadTooLarge = (message: string): ApiError =>
  new ApiError(413, 'payload_too_large', message);
