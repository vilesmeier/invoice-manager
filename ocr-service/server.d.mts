import type { Server } from 'node:http';

export interface OcrServiceOptions {
  host?: string;
  port?: number;
  lang?: string;
  dpi?: number;
  maxPages?: number;
  langPath?: string;
  cachePath?: string;
}

export interface OcrServiceRuntime {
  server: Server;
  port: number;
  engine: {
    lang: string;
    dpi: number;
    maxPages: number;
    close(): Promise<void>;
  };
  close(): Promise<void>;
}

export function startOcrService(options?: OcrServiceOptions): Promise<OcrServiceRuntime>;
