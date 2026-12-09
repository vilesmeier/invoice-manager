import { badRequest } from './errors.ts';
import { isValidDate, todayIso } from '../util/time.ts';

export const REIMBURSEMENT_STATUSES = ['unreimbursed', 'reimbursed', 'received'] as const;
export type ReimbursementStatus = (typeof REIMBURSEMENT_STATUSES)[number];

export const REIMBURSEMENT_LABELS: Record<ReimbursementStatus, string> = {
  unreimbursed: '未报销',
  reimbursed: '已报销（待到账）',
  received: '已到账',
};

export function reimbursementStatusLabel(
  status: ReimbursementStatus,
  reimbursedAmountCents: number | null,
  arrivedAmountCents: number | null,
): string {
  const registered = reimbursedAmountCents ?? 0;
  const arrived = arrivedAmountCents ?? 0;
  if (
    (status === 'reimbursed' || status === 'received') &&
    arrived > 0 &&
    arrived < registered
  ) {
    return '部分到账';
  }
  return REIMBURSEMENT_LABELS[status] ?? status;
}

export interface ReimbursementState {
  status: ReimbursementStatus;
  reimbursedAmountCents: number | null;
  reimbursementDate: string | null;
  arrivalDate: string | null;
  arrivedAmountCents: number | null;
}

export interface ReimbursementInput {
  status?: ReimbursementStatus;
  reimbursedAmountCents?: number | null;
  reimbursementDate?: string | null;
  arrivalDate?: string | null;
  arrivedAmountCents?: number | null;
}

export function isReimbursementStatus(value: unknown): value is ReimbursementStatus {
  return typeof value === 'string' && (REIMBURSEMENT_STATUSES as readonly string[]).includes(value);
}

function optionalDate(value: string | null | undefined, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (!isValidDate(value)) throw badRequest(`${field} 必须是 YYYY-MM-DD 格式的有效日期`);
  return value;
}

function optionalCents(value: number | null | undefined, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value)) throw badRequest(`${field} 必须是整数分`);
  if (value < 0) throw badRequest(`${field} 不能为负数`);
  return value;
}

/**
 * 报销状态机：
 * 未报销 → 已报销（登记报销金额与报销日期）→ 已到账（登记到账金额与到账日期）
 * 允许任意方向纠正，但目标状态所需字段必须齐全。
 */
export function applyReimbursementTransition(
  current: ReimbursementState,
  input: ReimbursementInput,
  invoiceTotalCents: number | null,
): ReimbursementState {
  const target = input.status ?? current.status;
  if (!isReimbursementStatus(target)) {
    throw badRequest('报销状态不合法');
  }

  if (target === 'unreimbursed') {
    return {
      status: 'unreimbursed',
      reimbursedAmountCents: null,
      reimbursementDate: null,
      arrivalDate: null,
      arrivedAmountCents: null,
    };
  }

  if (target === 'received' && current.status === 'unreimbursed') {
    throw badRequest('请先登记报销，再登记到账');
  }

  const reimbursedAmount =
    optionalCents(input.reimbursedAmountCents, '报销金额') ??
    current.reimbursedAmountCents ??
    (invoiceTotalCents === null ? null : Math.max(0, invoiceTotalCents));
  if (reimbursedAmount === null) {
    throw badRequest('登记报销时必须填写报销金额');
  }
  const reimbursementDate = optionalDate(input.reimbursementDate, '报销日期') ?? current.reimbursementDate ?? todayIso();

  if (target === 'reimbursed') {
    return {
      status: 'reimbursed',
      reimbursedAmountCents: reimbursedAmount,
      reimbursementDate,
      arrivalDate: null,
      arrivedAmountCents: null,
    };
  }

  const arrivedAmount = optionalCents(input.arrivedAmountCents, '实际到账金额') ?? reimbursedAmount;
  const arrivalDate = optionalDate(input.arrivalDate, '到账日期') ?? current.arrivalDate ?? todayIso();
  return {
    status: 'received',
    reimbursedAmountCents: reimbursedAmount,
    reimbursementDate,
    arrivalDate,
    arrivedAmountCents: arrivedAmount,
  };
}

export function reimbursementSummary(state: ReimbursementState): {
  registered: number;
  pendingArrival: number;
  arrived: number;
} {
  return {
    registered:
      state.status === 'reimbursed' || state.status === 'received' ? (state.reimbursedAmountCents ?? 0) : 0,
    pendingArrival: state.status === 'reimbursed' ? (state.reimbursedAmountCents ?? 0) : 0,
    arrived: state.status === 'received' ? (state.arrivedAmountCents ?? 0) : 0,
  };
}
