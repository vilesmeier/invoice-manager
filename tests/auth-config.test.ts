import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { loadConfig } from '../src/config.ts';

const keys = [
  'AUTH_MODE',
  'OIDC_ENABLED',
  'OIDC_AUTO_REGISTER',
  'OIDC_ISSUER',
  'OIDC_CLIENT_ID',
  'OIDC_CLIENT_SECRET',
  'LOCAL_LOGIN_ENABLED',
] as const;

const saved = new Map<string, string | undefined>(keys.map((key) => [key, process.env[key]]));

after(() => {
  for (const key of keys) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function resetEnv(): void {
  for (const key of keys) delete process.env[key];
  process.env.OIDC_ISSUER = 'https://sso.example.com';
  process.env.OIDC_CLIENT_ID = 'invoice-ledger';
  process.env.OIDC_CLIENT_SECRET = 'secret';
}

test('OIDC_ENABLED 可在 local 模式下开启 OIDC，并可关闭密码登录', () => {
  resetEnv();
  process.env.AUTH_MODE = 'local';
  process.env.OIDC_ENABLED = 'true';
  process.env.LOCAL_LOGIN_ENABLED = 'false';
  process.env.OIDC_AUTO_REGISTER = 'false';

  const config = loadConfig();
  assert.equal(config.auth.mode, 'local');
  assert.equal(config.auth.oidc.enabled, true);
  assert.equal(config.auth.oidc.autoRegister, false);
  assert.equal(config.auth.localLoginEnabled, false);
});

test('AUTH_MODE=oidc 保持 OIDC 默认开启、密码登录默认关闭', () => {
  resetEnv();
  process.env.AUTH_MODE = 'oidc';
  process.env.OIDC_AUTO_REGISTER = 'false';

  const config = loadConfig();
  assert.equal(config.auth.oidc.enabled, true);
  assert.equal(config.auth.oidc.autoRegister, false);
  assert.equal(config.auth.localLoginEnabled, false);
});

test('OIDC_ENABLED=false 可关闭 OIDC，并恢复密码登录默认值', () => {
  resetEnv();
  process.env.AUTH_MODE = 'oidc';
  process.env.OIDC_ENABLED = 'false';

  const config = loadConfig();
  assert.equal(config.auth.oidc.enabled, false);
  assert.equal(config.auth.localLoginEnabled, true);
});
