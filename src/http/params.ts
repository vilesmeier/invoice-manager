import type { Request } from 'express';

/** Express 5 的 params 可能是 string | string[]，统一取第一个字符串。 */
export function param(req: Request, name: string): string {
  const value = req.params[name];
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}
