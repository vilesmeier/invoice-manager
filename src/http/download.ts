import type { Response } from 'express';

export function sendBinary(
  res: Response,
  data: Buffer,
  options: { contentType: string; asciiName: string; displayName: string },
): void {
  res.setHeader('Content-Type', options.contentType);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${options.asciiName.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(
      options.displayName,
    )}`,
  );
  res.setHeader('Content-Length', String(data.length));
  res.send(data);
}
