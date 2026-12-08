#!/usr/bin/env node
/**
 * 第一阶段验收脚本（真实 HTTP，不使用 mock）：
 * 上传合成 PDF → 提取票号金额 → 人工确认 → 归入项目 → 查重 → 报销/到账 → 项目汇总 → CSV 导出。
 *
 * 用法：
 *   node scripts/e2e.mjs                       # 自动用临时数据目录启动一个实例
 *   E2E_BASE_URL=http://127.0.0.1:8080 node scripts/e2e.mjs   # 对已运行实例执行
 *   E2E_KEEP=1 node scripts/e2e.mjs            # 保留临时数据目录便于排查
 */
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const baseUrlOverride = process.env.E2E_BASE_URL ?? '';
const keepData = process.env.E2E_KEEP === '1';
const port = Number(process.env.E2E_PORT ?? 18080);
const runDir = resolve('tmp', `e2e-${Date.now()}`);
const samplesDir = resolve('samples');

if (!baseUrlOverride) {
  mkdirSync(runDir, { recursive: true });
  process.env.NODE_ENV = 'test';
  process.env.DATA_DIR = runDir;
  process.env.INVOICE_STORAGE_DIR = resolve(runDir, 'files');
  process.env.SQLITE_PATH = resolve(runDir, 'e2e.db');
  process.env.APP_HOST = '127.0.0.1';
  process.env.APP_PORT = String(port);
  process.env.ADMIN_EMAIL = 'e2e-admin@example.com';
  process.env.ADMIN_PASSWORD = 'e2e-password-123';
  process.env.ADMIN_NAME = '验收管理员';
  process.env.WORKSPACE_NAME = '验收工作空间';
  process.env.LOG_LEVEL = 'warn';
  // 默认部署不含 OCR：显式关闭，扫描件应进入手工录入路径
  process.env.OCR_ENABLED = 'false';
}

const results = [];
let runtime = null;

function pass(name, detail = '') {
  results.push({ name, ok: true, detail });
  console.log(`  ✓ ${name}${detail ? `  [${detail}]` : ''}`);
}

function fail(name, detail = '') {
  results.push({ name, ok: false, detail });
  console.log(`  ✗ ${name}${detail ? `  [${detail}]` : ''}`);
}

function check(name, condition, detail = '') {
  if (condition) pass(name, detail);
  else fail(name, detail);
  return Boolean(condition);
}

function equal(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  return check(name, ok, ok ? String(actual) : `实际=${JSON.stringify(actual)} 期望=${JSON.stringify(expected)}`);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }

  async request(path, options = {}) {
    const { method = 'GET', json, form } = options;
    const headers = {};
    if (this.cookies.size) {
      headers.cookie = [...this.cookies].map(([key, value]) => `${key}=${value}`).join('; ');
    }
    let body;
    if (form) {
      body = form;
    } else if (json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(json);
    }
    const response = await fetch(this.base + path, { method, headers, body });
    for (const raw of response.headers.getSetCookie?.() ?? []) {
      const [pair] = raw.split(';');
      const index = pair.indexOf('=');
      if (index < 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (!value || /Max-Age=0/i.test(raw)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const buffer = await response.clone().arrayBuffer();
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status, data, text, bytes: new Uint8Array(buffer), headers: response.headers };
  }
}

async function waitForInvoice(client, invoiceId, predicate, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const response = await client.request(`/api/invoices/${invoiceId}`);
    last = response.data;
    if (response.status === 200 && predicate(response.data)) return response.data;
    await sleep(200);
  }
  throw new Error(`等待发票状态超时：${JSON.stringify(last?.recognitionStatus ?? last)}`);
}

async function uploadFiles(client, names) {
  const form = new FormData();
  for (const name of names) {
    const bytes = readFileSync(resolve(samplesDir, name));
    form.append('files', new Blob([bytes], { type: 'application/pdf' }), basename(name));
  }
  return client.request('/api/invoices/upload', { method: 'POST', form });
}

async function main() {
  let baseUrl = baseUrlOverride;
  if (!baseUrl) {
    const { start } = await import('../src/server.ts');
    runtime = await start();
    baseUrl = `http://127.0.0.1:${port}`;
  }
  const client = new Client(baseUrl);

  console.log('\n【1】登录与项目准备');
  const login = await client.request('/api/auth/login', {
    method: 'POST',
    json: { email: process.env.ADMIN_EMAIL ?? 'e2e-admin@example.com', password: process.env.ADMIN_PASSWORD ?? 'e2e-password-123' },
  });
  check('管理员登录成功', login.status === 200, `HTTP ${login.status}`);

  const projectARes = await client.request('/api/projects', {
    method: 'POST',
    json: { name: '2025 年 3 月差旅', code: 'TRIP-2025-03' },
  });
  const projectA = projectARes.data;
  check('创建项目「2025 年 3 月差旅」', projectARes.status === 201 && projectA?.id, projectA?.id ?? '');
  const projectBRes = await client.request('/api/projects', {
    method: 'POST',
    json: { name: '2025 年 4 月团建' },
  });
  const projectB = projectBRes.data;

  console.log('\n【2】上传合成 PDF 并等待文字层识别');
  const up1 = await uploadFiles(client, ['digital-normal-catering.pdf']);
  const cateringId = up1.data.results[0].invoiceId;
  equal('上传返回 accepted', up1.data.results[0].status, 'accepted');
  const catering = await waitForInvoice(client, cateringId, (item) => item.recognitionStatus === 'needs_review');
  equal('识别状态为待核对', catering.recognitionStatus, 'needs_review');
  equal('票号（保留前导零/完整 20 位）', catering.invoiceNumber, '25312000000012345678');
  equal('开票日期', catering.issueDate, '2025-03-18');
  equal('价税合计（分）', catering.totalCents, 10600);
  equal('不含税金额（分）', catering.amountExclTaxCents, 10000);
  equal('税额（分）', catering.taxCents, 600);
  equal('销售方名称', catering.sellerName, '上海青柚餐饮管理有限公司');
  equal('识别来源', catering.recognitionSource, 'text_layer');
  check('明细行解析', catering.items?.length === 2, `${catering.items?.length ?? 0} 行`);

  console.log('\n【3】人工确认并入账');
  const confirm = await client.request(`/api/invoices/${cateringId}/confirm`, {
    method: 'POST',
    json: {
      invoiceType: 'digital_normal',
      invoiceNumber: '25312000000012345678',
      issueDate: '2025-03-18',
      sellerName: '上海青柚餐饮管理有限公司',
      sellerTaxId: '91310115MA1K9XYZ7Q',
      buyerName: '北京云杉科技有限公司',
      buyerTaxId: '91110108MA01ABCD5X',
      amountExclTaxCents: 10000,
      taxCents: 600,
      totalCents: 10600,
    },
  });
  check('确认入账成功', confirm.status === 200 && confirm.data.recognitionStatus === 'confirmed', `HTTP ${confirm.status}`);
  const assignA = await client.request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [cateringId], projectId: projectA.id },
  });
  equal('归入项目 A', assignA.data.changed, 1);

  console.log('\n【4】查重：相同文件 / 同票号不同文件 / 并发确认');
  const dupFile = await uploadFiles(client, ['digital-normal-catering.pdf']);
  equal('同文件改名上传判定为重复', dupFile.data.results[0].status, 'duplicate');
  equal('重复提示指向已有发票', dupFile.data.results[0].existingInvoiceId, cateringId);

  const sameNumberUp = await uploadFiles(client, ['digital-normal-catering-reissued.pdf']);
  const sameNumberId = sameNumberUp.data.results[0].invoiceId;
  equal('同票号不同文件仍可入收件箱', sameNumberUp.data.results[0].status, 'accepted');
  await waitForInvoice(client, sameNumberId, (item) => item.recognitionStatus === 'needs_review');
  const dupNumberConfirm = await client.request(`/api/invoices/${sameNumberId}/confirm`, {
    method: 'POST',
    json: {},
  });
  equal('同票号确认被拒绝（409）', dupNumberConfirm.status, 409);
  equal('冲突返回已有发票 ID', dupNumberConfirm.data?.error?.details?.existingInvoiceId, cateringId);

  // 并发：两张不同文件、同一票号，同时确认
  const raceUploads = await Promise.all([
    uploadFiles(client, ['duplicate-race-a.pdf']),
    uploadFiles(client, ['duplicate-race-b.pdf']),
  ]);
  const raceIds = raceUploads.map((item) => item.data.results[0].invoiceId);
  await waitForInvoice(client, raceIds[0], (item) => item.recognitionStatus === 'needs_review');
  await waitForInvoice(client, raceIds[1], (item) => item.recognitionStatus === 'needs_review');
  const racePatch = {
    invoiceType: 'digital_normal',
    invoiceNumber: '25312000000077778888',
    issueDate: '2025-04-02',
    sellerName: '北京同号测试服务中心',
    totalCents: 10600,
  };
  const raceResults = await Promise.all(
    raceIds.map((id) => client.request(`/api/invoices/${id}/confirm`, { method: 'POST', json: racePatch })),
  );
  const okCount = raceResults.filter((item) => item.status === 200).length;
  const conflictCount = raceResults.filter((item) => item.status === 409).length;
  check('并发确认仅一张入账', okCount === 1 && conflictCount === 1, `200×${okCount} / 409×${conflictCount}`);
  if (runtime) {
    const row = await runtime.db.get("SELECT COUNT(*) AS total FROM invoices WHERE dedup_key = 'DT:25312000000077778888'");
    equal('数据库层唯一索引兜底', Number(row.total), 1);
  }

  console.log('\n【5】其余票种：增值税电子发票 / 红字负数 / 扫描件');
  const hotelUp = await uploadFiles(client, ['vat-electronic-normal-hotel.pdf']);
  const hotelId = hotelUp.data.results[0].invoiceId;
  const hotel = await waitForInvoice(client, hotelId, (item) => item.recognitionStatus === 'needs_review');
  equal('增值税电子发票票种', hotel.invoiceType, 'vat_electronic_normal');
  equal('发票代码 + 8 位号码', `${hotel.invoiceCode}-${hotel.invoiceNumber}`, '044001900111-12345678');
  equal('价税合计 318.00', hotel.totalCents, 31800);
  await client.request(`/api/invoices/${hotelId}/confirm`, { method: 'POST', json: {} });
  await client.request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [hotelId], projectId: projectA.id },
  });

  const redUp = await uploadFiles(client, ['digital-special-red.pdf']);
  const redId = redUp.data.results[0].invoiceId;
  const red = await waitForInvoice(client, redId, (item) => item.recognitionStatus === 'needs_review');
  equal('红字票为负数金额', red.totalCents, -11300);
  equal('红字票种', red.invoiceType, 'digital_special');
  await client.request(`/api/invoices/${redId}/confirm`, { method: 'POST', json: {} });
  await client.request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [redId], projectId: projectA.id },
  });

  const scannedUp = await uploadFiles(client, ['scanned-no-text.pdf']);
  const scannedId = scannedUp.data.results[0].invoiceId;
  const scanned = await waitForInvoice(client, scannedId, (item) => item.recognitionStatus === 'failed');
  equal('扫描件（无文字层）识别失败', scanned.recognitionError?.code, 'no_text_layer');
  equal('失败原因提示 OCR', /OCR/.test(scanned.recognitionError?.message ?? ''), true);

  console.log('\n【6】失败发票手工录入并确认');
  const manualPatch = await client.request(`/api/invoices/${scannedId}`, {
    method: 'PATCH',
    json: {
      invoiceType: 'digital_normal',
      invoiceNumber: '25312000000055556666',
      issueDate: '2025-03-25',
      sellerName: '深圳手写录入服务部',
      totalCents: 8800,
      amountExclTaxCents: 8800,
      taxCents: 0,
      remark: '扫描件手工录入',
    },
  });
  check('手工录入成功', manualPatch.status === 200, `HTTP ${manualPatch.status}`);
  equal('人工字段来源标记', manualPatch.data.fieldSources.totalCents, 'manual');
  const manualConfirm = await client.request(`/api/invoices/${scannedId}/confirm`, { method: 'POST', json: {} });
  check('手工录入后确认入账', manualConfirm.status === 200 && manualConfirm.data.recognitionStatus === 'confirmed');
  await client.request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [scannedId], projectId: projectB.id },
  });

  console.log('\n【7】报销状态机：登记报销 → 到账');
  const reimburse = await client.request(`/api/invoices/${cateringId}/reimbursement`, {
    method: 'POST',
    json: { status: 'reimbursed', reimbursedAmountCents: 10600, reimbursementDate: '2025-03-19' },
  });
  equal('登记报销状态', reimburse.data.reimbursementStatus, 'reimbursed');
  equal('登记报销金额', reimburse.data.reimbursedAmountCents, 10600);
  const arrive = await client.request(`/api/invoices/${cateringId}/reimbursement`, {
    method: 'POST',
    json: { status: 'received', arrivedAmountCents: 10600, arrivalDate: '2025-03-26' },
  });
  equal('到账状态', arrive.data.reimbursementStatus, 'received');
  equal('实际到账金额', arrive.data.arrivedAmountCents, 10600);
  const hotelReimburse = await client.request(`/api/invoices/${hotelId}/reimbursement`, {
    method: 'POST',
    json: { status: 'reimbursed', reimbursedAmountCents: 31800, reimbursementDate: '2025-03-20' },
  });
  equal('第二张保持待到账', hotelReimburse.data.reimbursementStatus, 'reimbursed');
  const badReimburse = await client.request(`/api/invoices/${redId}/reimbursement`, {
    method: 'POST',
    json: { status: 'received' },
  });
  equal('未登记报销不能直接到账', badReimburse.status, 400);

  console.log('\n【8】项目汇总与筛选');
  const projectDetail = await client.request(`/api/projects/${projectA.id}`);
  const summary = projectDetail.data.summary;
  equal('项目 A 已确认张数', summary.invoiceCount, 3);
  equal('票面合计 106.00 + 318.00 - 113.00', summary.totalCents, 31100);
  equal('已登记报销金额', summary.registeredCents, 42400);
  equal('待到账金额', summary.pendingArrivalCents, 31800);
  equal('实际到账金额', summary.arrivedCents, 10600);
  check(
    '汇总展示文本',
    true,
    `已确认 ${summary.invoiceCount} 张，票面 ${(summary.totalCents / 100).toFixed(2)}，已登记 ${(
      summary.registeredCents / 100
    ).toFixed(2)}，待到账 ${(summary.pendingArrivalCents / 100).toFixed(2)}，已到账 ${(
      summary.arrivedCents / 100
    ).toFixed(2)}`,
  );
  const filtered = await client.request(`/api/invoices?projectId=${projectA.id}&pageSize=100`);
  equal('按项目筛选发票数', filtered.data.items.length, 3);
  const receivedOnly = await client.request('/api/invoices?reimbursementStatus=received&pageSize=100');
  equal('按报销状态筛选', receivedOnly.data.items.length, 1);

  console.log('\n【9】CSV 导出');
  const csv = await client.request(`/api/invoices/export.csv?projectId=${projectA.id}`);
  check('CSV 返回 200', csv.status === 200, `HTTP ${csv.status}`);
  const bom = [...csv.bytes.slice(0, 3)].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
  check('CSV 带 UTF-8 BOM', csv.bytes[0] === 0xef && csv.bytes[1] === 0xbb && csv.bytes[2] === 0xbf, `首字节 ${bom}`);
  check('CSV 含表头与票号', csv.text.includes('发票号码') && csv.text.includes('25312000000012345678'));
  const csvLines = csv.text.trim().split('\r\n');
  equal('CSV 行数（表头 + 3 张）', csvLines.length, 4);

  console.log('\n【10】原件访问与跨工作空间隔离');
  const original = await client.request(`/api/invoices/${cateringId}/original`);
  check('登录用户可预览原件', original.status === 200, `HTTP ${original.status}`);
  const download = await client.request(`/api/invoices/${cateringId}/download`);
  check('登录用户可下载原件', download.status === 200, `HTTP ${download.status}`);

  const anonymous = new Client(baseUrl);
  const anonList = await anonymous.request('/api/invoices');
  equal('未登录访问列表被拒绝', anonList.status, 401);
  const anonOriginal = await anonymous.request(`/api/invoices/${cateringId}/original`);
  equal('未登录访问原件被拒绝', anonOriginal.status, 401);

  if (runtime) {
    const { hashPassword } = await import('../src/auth/password.ts');
    const { createUserWithMembership } = await import('../src/auth/session.ts');
    const { newId, nowIso } = await import('../src/util/time.ts');
    const otherWorkspaceId = newId();
    await runtime.db.run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', [
      otherWorkspaceId,
      '隔离测试工作空间',
      nowIso(),
    ]);
    await createUserWithMembership(runtime.db, {
      email: 'other@example.com',
      displayName: '另一空间成员',
      passwordHash: await hashPassword('other-password-123'),
      role: 'admin',
      workspaceId: otherWorkspaceId,
    });
    const otherClient = new Client(baseUrl);
    const otherLogin = await otherClient.request('/api/auth/login', {
      method: 'POST',
      json: { email: 'other@example.com', password: 'other-password-123' },
    });
    check('第二工作空间账号登录成功', otherLogin.status === 200, `HTTP ${otherLogin.status}`);
    const crossInvoice = await otherClient.request(`/api/invoices/${cateringId}`);
    equal('跨空间读取发票返回 404', crossInvoice.status, 404);
    const crossOriginal = await otherClient.request(`/api/invoices/${cateringId}/original`);
    equal('跨空间读取原件返回 404', crossOriginal.status, 404);
    const crossProject = await otherClient.request(`/api/projects/${projectA.id}`);
    equal('跨空间读取项目返回 404', crossProject.status, 404);
    const otherList = await otherClient.request('/api/invoices');
    equal('另一空间列表为空', otherList.data.total, 0);
  }

  console.log('\n【11】报销批次：草稿、登记、CSV');
  const projectCRes = await client.request('/api/projects', {
    method: 'POST',
    json: { name: '2025 年 5 月报销批次' },
  });
  check('创建批次测试项目', projectCRes.status === 201 && projectCRes.data?.id, projectCRes.data?.id ?? '');
  const projectC = projectCRes.data;
  const leadingUp = await uploadFiles(client, ['digital-normal-leading-zero.pdf']);
  const leadingId = leadingUp.data.results[0].invoiceId;
  await waitForInvoice(client, leadingId, (item) => item.recognitionStatus === 'needs_review');
  await client.request(`/api/invoices/${leadingId}/confirm`, { method: 'POST', json: {} });
  const reissuedUp = await uploadFiles(client, ['digital-normal-catering-reissued2.pdf']);
  const reissuedId = reissuedUp.data.results[0].invoiceId;
  await waitForInvoice(client, reissuedId, (item) => item.recognitionStatus === 'needs_review');
  const reissuedNumber = '25312000000088889999';
  const reissuedConfirm = await client.request(`/api/invoices/${reissuedId}/confirm`, {
    method: 'POST',
    json: { invoiceNumber: reissuedNumber },
  });
  check('同号重开票改为唯一票号后确认', reissuedConfirm.status === 200, `HTTP ${reissuedConfirm.status}`);
  await client.request('/api/invoices/bulk/project', {
    method: 'POST',
    json: { invoiceIds: [leadingId, reissuedId], projectId: projectC.id },
  });

  const createdBatch = await client.request('/api/reimbursement-batches', {
    method: 'POST',
    json: { projectId: projectC.id, invoiceIds: [leadingId, reissuedId], name: '五月报销草稿' },
  });
  check(
    '创建报销草稿批次',
    createdBatch.status === 201 && createdBatch.data?.status === 'draft',
    `HTTP ${createdBatch.status}`,
  );
  equal('草稿票数', createdBatch.data?.summary?.invoiceCount, 2);
  equal('草稿默认金额合计', createdBatch.data?.summary?.plannedTotalCents, 21200);
  const batchId = createdBatch.data.id;
  const renamedBatch = await client.request(`/api/reimbursement-batches/${batchId}`, {
    method: 'PATCH',
    json: { name: '五月差旅报销' },
  });
  equal('草稿改名', renamedBatch.data?.name, '五月差旅报销');

  const registeredBatch = await client.request(`/api/reimbursement-batches/${batchId}/register`, {
    method: 'POST',
    json: {
      reimbursementDate: '2025-05-20',
      items: [
        { invoiceId: leadingId, amountCents: 10000 },
        { invoiceId: reissuedId, amountCents: 10600 },
      ],
    },
  });
  check(
    '批次登记成功',
    registeredBatch.status === 200 && registeredBatch.data?.status === 'registered',
    `HTTP ${registeredBatch.status}`,
  );
  equal('登记金额合计', registeredBatch.data?.summary?.registeredCents, 20600);
  const duplicateBatchRegister = await client.request(`/api/reimbursement-batches/${batchId}/register`, {
    method: 'POST',
    json: { reimbursementDate: '2025-05-20' },
  });
  equal('重复登记被拒绝', duplicateBatchRegister.status, 409);
  const lockedRename = await client.request(`/api/reimbursement-batches/${batchId}`, {
    method: 'PATCH',
    json: { name: '不应生效' },
  });
  equal('登记后批次锁定', lockedRename.status, 409);

  const batchCsv = await client.request(`/api/reimbursement-batches/${batchId}/csv`);
  check('批次 CSV 返回 200', batchCsv.status === 200, `HTTP ${batchCsv.status}`);
  check(
    '批次 CSV 带 BOM',
    batchCsv.bytes[0] === 0xef && batchCsv.bytes[1] === 0xbb && batchCsv.bytes[2] === 0xbf,
  );
  const batchCsvLines = batchCsv.text.trim().split('\r\n');
  equal('批次 CSV 行数（表头 + 2 张）', batchCsvLines.length, 3);
  check(
    '批次 CSV 含两张票号',
    batchCsv.text.includes('00123456789012345678') && batchCsv.text.includes(reissuedNumber),
  );

  await client.request(`/api/invoices/${leadingId}/reimbursement`, {
    method: 'POST',
    json: { status: 'received', arrivedAmountCents: 10000, arrivalDate: '2025-05-28' },
  });
  const batchDetail = await client.request(`/api/reimbursement-batches/${batchId}`);
  const projectCDetail = await client.request(`/api/projects/${projectC.id}`);
  equal('批次待到账', batchDetail.data?.summary?.pendingArrivalCents, 10600);
  equal('批次实际到账', batchDetail.data?.summary?.arrivedCents, 10000);
  equal(
    '批次汇总与项目汇总一致（已登记）',
    batchDetail.data?.summary?.registeredCents,
    projectCDetail.data?.summary?.registeredCents,
  );
  equal(
    '批次汇总与项目汇总一致（待到账）',
    batchDetail.data?.summary?.pendingArrivalCents,
    projectCDetail.data?.summary?.pendingArrivalCents,
  );
  equal(
    '批次汇总与项目汇总一致（已到账）',
    batchDetail.data?.summary?.arrivedCents,
    projectCDetail.data?.summary?.arrivedCents,
  );

  console.log('\n【12】健康检查');
  const health = await anonymous.request('/healthz');
  check('健康检查正常', health.status === 200 && health.data.status === 'ok', JSON.stringify(health.data.checks));

  const failed = results.filter((item) => !item.ok);
  console.log('\n──────────────── 验收结果 ────────────────');
  console.log(`通过 ${results.length - failed.length} / ${results.length}`);
  if (failed.length) {
    console.log('失败项：');
    for (const item of failed) console.log(`  ✗ ${item.name} ${item.detail}`);
  }
  return failed.length;
}

let exitCode = 0;
try {
  exitCode = await main();
} catch (error) {
  console.error('\n验收脚本异常：', error);
  exitCode = 1;
} finally {
  if (runtime) {
    await runtime.db.close().catch(() => undefined);
    await new Promise((done) => runtime.server.close(done));
    if (!keepData) rmSync(runDir, { recursive: true, force: true });
    else console.log(`临时数据保留在 ${runDir}`);
  }
}
process.exit(exitCode === 0 ? 0 : 1);
