export class ApiClientError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function api(path, options = {}) {
  const { method = 'GET', body, raw = false } = options;
  const init = { method, headers: {}, credentials: 'same-origin' };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  const response = await fetch(path, init);
  if (raw) {
    if (!response.ok) throw new ApiClientError('请求失败', response.status);
    return response;
  }
  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { error: { message: text } };
    }
  }
  if (!response.ok) {
    const error = payload?.error ?? {};
    throw new ApiClientError(
      error.message ?? `请求失败（HTTP ${response.status}）`,
      response.status,
      error.code,
      error.details,
    );
  }
  return payload;
}

export const auth = {
  me: () => api('/api/auth/me'),
  login: (email, password) => api('/api/auth/login', { method: 'POST', body: { email, password } }),
  logout: () => api('/api/auth/logout', { method: 'POST' }),
};

export const invoices = {
  list: (params) => api(`/api/invoices?${new URLSearchParams(params)}`),
  detail: (id) => api(`/api/invoices/${id}`),
  upload: (files) => {
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    return api('/api/invoices/upload', { method: 'POST', body: form });
  },
  update: (id, patch) => api(`/api/invoices/${id}`, { method: 'PATCH', body: patch }),
  confirm: (id, patch) => api(`/api/invoices/${id}/confirm`, { method: 'POST', body: patch }),
  retry: (id) => api(`/api/invoices/${id}/retry`, { method: 'POST' }),
  reimbursement: (id, patch) => api(`/api/invoices/${id}/reimbursement`, { method: 'POST', body: patch }),
  assignProject: (invoiceIds, projectId) =>
    api('/api/invoices/bulk/project', { method: 'POST', body: { invoiceIds, projectId } }),
  remove: (id) => api(`/api/invoices/${id}`, { method: 'DELETE' }),
  exportUrl: (params) => `/api/invoices/export.csv?${new URLSearchParams(params)}`,
};

export const projects = {
  list: (includeArchived = false) => api(`/api/projects?includeArchived=${includeArchived ? '1' : '0'}`),
  detail: (id) => api(`/api/projects/${id}`),
  create: (payload) => api('/api/projects', { method: 'POST', body: payload }),
  update: (id, payload) => api(`/api/projects/${id}`, { method: 'PATCH', body: payload }),
  archive: (id) => api(`/api/projects/${id}/archive`, { method: 'POST' }),
};

export const batches = {
  list: (params = {}) => api(`/api/reimbursement-batches?${new URLSearchParams(params)}`),
  detail: (id) => api(`/api/reimbursement-batches/${id}`),
  create: (payload) => api('/api/reimbursement-batches', { method: 'POST', body: payload }),
  update: (id, payload) =>
    api(`/api/reimbursement-batches/${id}`, { method: 'PATCH', body: payload }),
  addInvoices: (id, invoiceIds) =>
    api(`/api/reimbursement-batches/${id}/invoices`, {
      method: 'POST',
      body: { invoiceIds },
    }),
  removeInvoice: (id, invoiceId) =>
    api(`/api/reimbursement-batches/${id}/invoices/${invoiceId}`, { method: 'DELETE' }),
  updateAmount: (id, invoiceId, amountCents) =>
    api(`/api/reimbursement-batches/${id}/invoices/${invoiceId}`, {
      method: 'PATCH',
      body: { amountCents },
    }),
  register: (id, payload) =>
    api(`/api/reimbursement-batches/${id}/register`, { method: 'POST', body: payload }),
  registerArrival: (id, payload) =>
    api(`/api/reimbursement-batches/${id}/arrivals`, { method: 'POST', body: payload }),
  correctArrival: (id, arrivalId, payload) =>
    api(`/api/reimbursement-batches/${id}/arrivals/${arrivalId}/correct`, {
      method: 'POST',
      body: payload,
    }),
  reverseArrival: (id, arrivalId, payload) =>
    api(`/api/reimbursement-batches/${id}/arrivals/${arrivalId}/reverse`, {
      method: 'POST',
      body: payload,
    }),
  csvUrl: (id) => `/api/reimbursement-batches/${id}/csv`,
  exportUrl: (id) => `/api/reimbursement-batches/${id}/export`,
  xlsxUrl: (id) => `/api/reimbursement-batches/${id}/export.xlsx`,
  originalsUrl: (id) => `/api/reimbursement-batches/${id}/originals.zip`,
};

export const members = {
  list: () => api('/api/members'),
  create: (payload) => api('/api/members', { method: 'POST', body: payload }),
  update: (id, payload) => api(`/api/members/${id}`, { method: 'PATCH', body: payload }),
  remove: (id) => api(`/api/members/${id}`, { method: 'DELETE' }),
};

export const system = {
  meta: () => api('/api/meta'),
  summary: () => api('/api/workspace/summary'),
  health: () => api('/healthz'),
};
