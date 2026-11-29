import { getIntlLocale, translate } from '../i18n/runtime.js';

// Ranked report history (CTP migration 463). Reasons are the ones players pick (CTP 239).
export const REPORT_PAGE_SIZE = 25;
export const REPORT_REASON_IDS = Object.freeze(['cheating', 'toxicity', 'griefing', 'afk', 'banned_loadout', 'exploit', 'account', 'other']);
export const REPORT_PERIODS = Object.freeze([7, 30, 90, 365]);
export const DEFAULT_REPORT_PERIOD = 30;

export const reasonLabel = id => translate(`manager.reports.reason.${REPORT_REASON_IDS.includes(id) ? id : 'other'}`);
export const periodLabel = days => (REPORT_PERIODS.includes(days) ? translate(`manager.reports.period${days}`) : translate('manager.reports.periodAll'));
export const reportsOffset = value => (/^\d{1,6}$/.test(value || '') ? Number(value) : 0);
export const reportsReason = value => (REPORT_REASON_IDS.includes(value) ? value : '');
/** URL value -> days; "all" is the whole history, anything else unknown falls back to 30 days. */
export function reportsDays(value) {
  if (value === 'all') return null;
  const days = Number(value);
  return REPORT_PERIODS.includes(days) ? days : DEFAULT_REPORT_PERIOD;
}
export function reportsQuery({ reason, days, userId, offset }) {
  const params = new URLSearchParams({ limit: String(REPORT_PAGE_SIZE), offset: String(offset || 0) });
  if (reason) params.set('reason', reason);
  if (days) params.set('days', String(days));
  if (userId) params.set('user_id', userId);
  return params;
}
export const formatCount = value => Number(value).toLocaleString(getIntlLocale());
export const accountName = account => account?.username || translate('manager.reports.unknownAccount');
export const pageRange = page => ({ from: page.total ? page.offset + 1 : 0, to: Math.min(page.offset + page.limit, page.total), total: page.total });
/** Reasons with at least one report, most frequent first. */
export const reasonRows = byReason => REPORT_REASON_IDS.filter(id => byReason?.[id] > 0)
  .map(id => ({ id, count: byReason[id] })).sort((a, b) => b.count - a.count || REPORT_REASON_IDS.indexOf(a.id) - REPORT_REASON_IDS.indexOf(b.id));
