import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

/**
 * 极简 .env 读取：不覆盖已存在的环境变量。
 * 生产环境建议由 Docker Compose 直接注入环境变量。
 */
export function loadDotEnv(file = resolve(process.cwd(), '.env')): void {
  if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function str(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    throw new Error(`环境变量 ${name} 必须是整数，当前值：${raw}`);
  }
  return parsed;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  throw new Error(`环境变量 ${name} 必须是布尔值（true/false），当前值：${raw}`);
}

function resolvedPath(name: string, fallback: string): string {
  const value = str(name, fallback);
  return isAbsolute(value) ? value : resolve(process.cwd(), value);
}

export type AuthMode = 'local' | 'oidc';
export type OcrPurpose = 'text_recognition' | 'rich_layout_recognition';
export type DatabaseDriver = 'sqlite' | 'postgres';

export interface AppConfig {
  readonly env: string;
  readonly host: string;
  readonly port: number;
  readonly publicDir: string;
  readonly dataDir: string;
  readonly storageDir: string;
  readonly appBaseUrl: string;
  readonly db: {
    readonly driver: DatabaseDriver;
    readonly sqlitePath: string;
    readonly postgres: {
      readonly url: string;
      readonly ssl: boolean;
      readonly maxConnections: number;
    };
  };
  readonly auth: {
    readonly mode: AuthMode;
    readonly localLoginEnabled: boolean;
    readonly sessionCookieName: string;
    readonly sessionDays: number;
    readonly secureCookie: boolean;
    readonly oidc: {
      readonly enabled: boolean;
      readonly autoRegister: boolean;
      readonly issuer: string;
      readonly clientId: string;
      readonly clientSecret: string;
      readonly redirectUri: string;
      readonly scopes: string;
      readonly bootstrapAdmin: boolean;
      readonly buttonLabel: string;
    };
  };
  readonly upload: {
    readonly maxFileBytes: number;
    readonly maxFiles: number;
    readonly maxPages: number;
  };
  readonly recognition: {
    readonly concurrency: number;
    readonly minTextChars: number;
  };
  readonly seed: {
    readonly adminEmail: string;
    readonly adminPassword: string;
    readonly adminName: string;
    readonly workspaceName: string;
  };
  readonly ocr: {
    readonly enabled: boolean;
    readonly apiUrl: string;
    readonly apiKey: string;
    readonly purpose: OcrPurpose;
    readonly timeoutMs: number;
  };
  readonly vision: {
    readonly enabled: boolean;
    readonly baseUrl: string;
    readonly model: string;
    readonly apiKey: string;
  };
  readonly mail: {
    readonly credentialKey: string;
    readonly defaultIntervalMinutes: number;
    readonly maxMessagesPerSync: number;
    readonly maxAttachmentBytes: number;
    readonly schedulerEnabled: boolean;
  };
  readonly assistant: {
    readonly enabled: boolean;
    readonly baseUrl: string;
    readonly model: string;
    readonly apiKey: string;
    readonly timeoutMs: number;
    readonly maxSteps: number;
  };
}

export function loadConfig(): AppConfig {
  loadDotEnv();

  const driver = str('DATABASE_DRIVER', 'sqlite').toLowerCase();
  if (driver !== 'sqlite' && driver !== 'postgres') {
    throw new Error(`DATABASE_DRIVER 只能是 sqlite 或 postgres，当前值：${driver}`);
  }
  const databaseUrl = str('DATABASE_URL', '');
  if (driver === 'postgres' && !databaseUrl) {
    throw new Error('DATABASE_DRIVER=postgres 时必须配置 DATABASE_URL');
  }

  const authMode = str('AUTH_MODE', 'local').toLowerCase();
  if (authMode !== 'local' && authMode !== 'oidc') {
    throw new Error(`AUTH_MODE 只能是 local 或 oidc，当前值：${authMode}`);
  }
  const oidcEnabled = bool('OIDC_ENABLED', authMode === 'oidc');
  if (oidcEnabled) {
    const issuer = str('OIDC_ISSUER', '');
    const clientId = str('OIDC_CLIENT_ID', '');
    if (!issuer || !clientId) {
      throw new Error('启用 OIDC 时必须配置 OIDC_ISSUER 与 OIDC_CLIENT_ID');
    }
  }

  const dataDir = resolvedPath('DATA_DIR', './data');
  const storageDir = resolvedPath('INVOICE_STORAGE_DIR', resolve(dataDir, 'files'));
  const sqlitePath = resolvedPath('SQLITE_PATH', resolve(dataDir, 'invoice.db'));
  const host = str('APP_HOST', '127.0.0.1');
  const port = int('APP_PORT', 8080);
  const appBaseUrl = str('APP_BASE_URL', `http://${host}:${port}`).replace(/\/$/, '');
  const oidcRedirectUri = str('OIDC_REDIRECT_URI', `${appBaseUrl}/api/auth/oidc/callback`);
  const localLoginDefault = authMode === 'local' || !oidcEnabled;
  const localLoginEnabled = bool('LOCAL_LOGIN_ENABLED', localLoginDefault);
  if (!localLoginEnabled && !oidcEnabled) {
    throw new Error('LOCAL_LOGIN_ENABLED=false 时必须启用 OIDC，否则没有任何登录方式');
  }

  const ocrEnabled = bool('OCR_ENABLED', false);
  const ocrPurpose = str('OCR_PURPOSE', 'text_recognition');
  if (ocrPurpose !== 'text_recognition' && ocrPurpose !== 'rich_layout_recognition') {
    throw new Error('OCR_PURPOSE 只能是 text_recognition 或 rich_layout_recognition');
  }
  const ocrApiUrl = str('OCR_API_URL', 'https://api.deepseek.com/v1/tools/ocr');
  const ocrApiKey = str('OCR_API_KEY', '') || str('DEEPSEEK_API_KEY', '');
  if (ocrEnabled && (!ocrApiUrl || !ocrApiKey)) {
    throw new Error('OCR_ENABLED=true 时必须配置 OCR_API_URL 与 OCR_API_KEY（或 DEEPSEEK_API_KEY）');
  }

  return {
    env: str('NODE_ENV', 'development'),
    host,
    port,
    publicDir: resolvedPath('PUBLIC_DIR', './public'),
    dataDir,
    storageDir,
    appBaseUrl,
    db: {
      driver,
      sqlitePath,
      postgres: {
        url: databaseUrl,
        ssl: bool('DATABASE_SSL', false),
        maxConnections: Math.max(1, int('DATABASE_POOL_MAX', 10)),
      },
    },
    auth: {
      mode: authMode,
      localLoginEnabled,
      sessionCookieName: str('SESSION_COOKIE_NAME', 'invoice_sid'),
      sessionDays: int('SESSION_DAYS', 14),
      secureCookie: bool('COOKIE_SECURE', false),
      oidc: {
        enabled: oidcEnabled,
        autoRegister: bool('OIDC_AUTO_REGISTER', true),
        issuer: str('OIDC_ISSUER', ''),
        clientId: str('OIDC_CLIENT_ID', ''),
        clientSecret: str('OIDC_CLIENT_SECRET', ''),
        redirectUri: oidcRedirectUri,
        scopes: str('OIDC_SCOPES', 'openid email profile'),
        bootstrapAdmin: bool('OIDC_BOOTSTRAP_ADMIN', true),
        buttonLabel: str('OIDC_BUTTON_LABEL', '使用统一登录'),
      },
    },
    upload: {
      maxFileBytes: int('MAX_UPLOAD_MB', 10) * 1024 * 1024,
      maxFiles: int('MAX_UPLOAD_FILES', 20),
      maxPages: int('MAX_PDF_PAGES', 5),
    },
    recognition: {
      concurrency: Math.max(1, int('RECOGNITION_CONCURRENCY', 2)),
      minTextChars: int('RECOGNITION_MIN_TEXT_CHARS', 30),
    },
    seed: {
      adminEmail: str('ADMIN_EMAIL', 'admin@example.com').toLowerCase(),
      adminPassword: str('ADMIN_PASSWORD', 'change-me-now'),
      adminName: str('ADMIN_NAME', '管理员'),
      workspaceName: str('WORKSPACE_NAME', '默认工作空间'),
    },
    ocr: {
      enabled: ocrEnabled,
      apiUrl: ocrApiUrl,
      apiKey: ocrApiKey,
      purpose: ocrPurpose as OcrPurpose,
      timeoutMs: Math.max(1000, int('OCR_TIMEOUT_MS', 180000)),
    },
    vision: {
      enabled: bool('VISION_ENABLED', false),
      baseUrl: str('VISION_BASE_URL', ''),
      model: str('VISION_MODEL', ''),
      apiKey: str('VISION_API_KEY', ''),
    },
    mail: {
      credentialKey: str('MAIL_CREDENTIAL_KEY', ''),
      defaultIntervalMinutes: Math.max(5, int('MAIL_DEFAULT_INTERVAL_MINUTES', 15)),
      maxMessagesPerSync: Math.max(1, int('MAIL_MAX_MESSAGES_PER_SYNC', 50)),
      maxAttachmentBytes: int('MAIL_MAX_ATTACHMENT_MB', 10) * 1024 * 1024,
      schedulerEnabled: bool('MAIL_SCHEDULER_ENABLED', true),
    },
    assistant: {
      enabled: bool('ASSISTANT_ENABLED', false),
      baseUrl: str('ASSISTANT_BASE_URL', ''),
      model: str('ASSISTANT_MODEL', ''),
      apiKey: str('ASSISTANT_API_KEY', ''),
      timeoutMs: int('ASSISTANT_TIMEOUT_MS', 60000),
      maxSteps: Math.max(1, int('ASSISTANT_MAX_STEPS', 6)),
    },
  };
}
