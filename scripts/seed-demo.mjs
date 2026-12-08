#!/usr/bin/env node
/**
 * 向已运行的实例写入演示数据（仅用于本地验收/截图）：
 * 3 个项目、4 张已确认发票、1 张待核对、1 张识别失败。
 *
 * 用法：node scripts/seed-demo.mjs
 * 环境：BASE_URL / ADMIN_EMAIL / ADMIN_PASSWORD
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const baseUrl = process.env.BASE_URL ?? 'http://127.0.0.1:8080';
const email = process.env.ADMIN_EMAIL ?? 'admin@example.com';
const password = process.env.ADMIN_PASSWORD ?? 'invoice-admin-2025';

const cookies = new Map();

async function request(path, options = {}) {
  const { method = 'GET', json, form } = options;
  const headers = {};
  if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  let body;
  if (form) body = form;
  else if (json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const response = await fetch(baseUrl + path, { method, headers, body });
  for (const raw of response.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index > 0) cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${text.slice(0, 200)}`);
  return data;
}

async function upload(name) {
  const form = new FormData();
  form.append('files', new Blob([readFileSync(resolve('samples', name))], { type: 'application/pdf' }), name);
  const result = await request('/api/invoices/upload', { method: 'POST', form });
  return result.results[0];
}

async function waitStatus(id, statuses, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const item = await request(`/api/invoices/${id}`);
    if (statuses.includes(item.recognitionStatus)) return item;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`发票 ${id} 未进入状态 ${statuses.join('/')}`);
}

async function main() {
  await request('/api/auth/login', { method: 'POST', json: { email, password } });
  console.log('已登录');

  const existing = (await request('/api/projects?includeArchived=1')).items;
  const ensureProject = async (name, code) => {
    const found = existing.find((project) => project.name === name);
    if (found) return found;
    return request('/api/projects', { method: 'POST', json: { name, code } });
  };
  const projectA = await ensureProject('2025 年 Q1 差旅报销', 'TRIP-2025-Q1');
  const projectB = await ensureProject('2025 年 4 月团建', 'TEAM-2025-04');
  console.log('项目就绪：', projectA.name, '/', projectB.name);

  const list = await request('/api/invoices?pageSize=200');
  const numbers = new Set(list.items.map((item) => item.invoiceNumber).filter(Boolean));
  if (numbers.has('25312000000012345678')) {
    console.log('演示发票已存在，跳过重复写入');
    return;
  }

  // 1. 数电普票：确认 → 归类 → 报销 → 到账
  const catering = await upload('digital-normal-catering.pdf');
  await waitStatus(catering.invoiceId, ['needs_review']);
  await request(`/api/invoices/${catering.invoiceId}/confirm`, { method: 'POST', json: {} });
  await request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [catering.invoiceId], projectId: projectA.id },
  });
  await request(`/api/invoices/${catering.invoiceId}/reimbursement`, {
    method: 'POST',
    json: { status: 'reimbursed', reimbursedAmountCents: 10600, reimbursementDate: '2025-03-19' },
  });
  await request(`/api/invoices/${catering.invoiceId}/reimbursement`, {
    method: 'POST',
    json: { status: 'received', arrivedAmountCents: 10600, arrivalDate: '2025-03-26' },
  });
  console.log('数电普票：已确认 / 已归类 / 已到账');

  // 2. 增值税电子普通发票：确认 → 归类 → 待到账
  const hotel = await upload('vat-electronic-normal-hotel.pdf');
  await waitStatus(hotel.invoiceId, ['needs_review']);
  await request(`/api/invoices/${hotel.invoiceId}/confirm`, { method: 'POST', json: {} });
  await request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [hotel.invoiceId], projectId: projectA.id },
  });
  await request(`/api/invoices/${hotel.invoiceId}/reimbursement`, {
    method: 'POST',
    json: { status: 'reimbursed', reimbursedAmountCents: 31800, reimbursementDate: '2025-03-20' },
  });
  console.log('增值税电子发票：已确认 / 待到账');

  // 3. 红字发票：确认 → 归类（负数）
  const red = await upload('digital-special-red.pdf');
  await waitStatus(red.invoiceId, ['needs_review']);
  await request(`/api/invoices/${red.invoiceId}/confirm`, { method: 'POST', json: {} });
  await request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [red.invoiceId], projectId: projectA.id },
  });
  console.log('红字发票：已确认（负数）');

  // 4. 团建项目：一张已确认发票（未报销）
  const team = await upload('duplicate-race-a.pdf');
  await waitStatus(team.invoiceId, ['needs_review']);
  await request(`/api/invoices/${team.invoiceId}/confirm`, { method: 'POST', json: {} });
  await request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [team.invoiceId], projectId: projectB.id },
  });
  console.log('团建项目：已确认 1 张');

  // 5. 同票号重开件：留在收件箱待核对，用于演示查重提示
  const reissued = await upload('digital-normal-catering-reissued.pdf');
  await waitStatus(reissued.invoiceId, ['needs_review']);
  console.log('同号重开件：已进入待核对（查重演示）');

  // 6. 扫描件：识别失败，演示手工录入入口
  const scanned = await upload('scanned-no-text.pdf');
  await waitStatus(scanned.invoiceId, ['failed']);
  console.log('扫描件：识别失败（手工录入演示）');

  console.log('\n演示数据写入完成');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
