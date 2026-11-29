import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { Flag, RefreshCw } from 'lucide-react';
import { api } from '../api.js';
import { useApp, useData } from '../context.jsx';
import { Spinner } from '../components/ui.jsx';
import { DataTable, Empty } from '../operations/ui.jsx';
import { dateTime } from '../operations/model.js';
import { ReportEvidenceLinks } from '../operations/ReportEvidenceLinks.jsx';
import { canManageRanked } from '../../../shared/access.js';
import { managerUserId, playerWorkspacePath } from '../navigation.js';
import { translate } from '../i18n/runtime.js';
import {
  REPORT_PERIODS, REPORT_REASON_IDS, accountName, formatCount, pageRange, periodLabel, reasonLabel,
  reportsDays, reportsOffset, reportsQuery, reportsReason,
} from './rankedReportsModel.js';
import '../operations/operations.css';
import './ranked-reports.css';

/** A player's name opens the ficha; closed accounts are marked. */
export function AccountCell({ account, returnTo }) {
  const path = playerWorkspacePath(account.id, returnTo);
  return <span className="rr-account">{path ? <Link to={path}>{accountName(account)}</Link> : accountName(account)}
    {account.closed && <span className="rr-closed">{translate('manager.reports.closed')}</span>}</span>;
}

export function ReportTable({ rows, returnTo, showReported = true, showReporter = true, empty, emptyDetail }) {
  const columns = [
    { key: 'created_at', title: translate('manager.reports.date'), render: row => <span className="rr-date">{dateTime(row.created_at)}</span> },
    showReported && { key: 'reported', title: translate('manager.reports.reported'), render: row => <AccountCell account={row.reported} returnTo={returnTo} /> },
    showReporter && { key: 'reporter', title: translate('manager.reports.reporter'), render: row => <AccountCell account={row.reporter} returnTo={returnTo} /> },
    { key: 'reason', title: translate('manager.reports.reason'), render: row => <span className="rr-reason">{reasonLabel(row.reason)}</span> },
    { key: 'details', title: translate('manager.reports.details'), render: row => row.details
      ? <div className="rr-details"><p>{row.details}</p><ReportEvidenceLinks details={row.details} /></div> : '—' },
    { key: 'lobby_id', title: translate('manager.reports.match'), render: row => <Link className="rr-match" to={`/ranked/partidas/${row.lobby_id}`}>{translate('manager.reports.openMatch')} ↗</Link> },
  ].filter(Boolean);
  return <DataTable rows={rows} columns={columns} empty={empty} emptyDetail={emptyDetail} />;
}

export function ReportPager({ page, busy, onPage }) {
  if (!page.total || page.total <= page.limit) return null;
  const range = pageRange(page);
  return <div className="rr-pager">
    <button className="btn sm" disabled={busy || page.offset === 0} onClick={() => onPage(Math.max(0, page.offset - page.limit))}>{translate('manager.reports.newer')}</button>
    <span className="muted">{translate('manager.reports.pageInfo', { from: formatCount(range.from), to: formatCount(range.to), total: formatCount(range.total) })}</span>
    <button className="btn sm" disabled={busy || !page.has_more} onClick={() => onPage(page.offset + page.limit)}>{translate('manager.reports.older')}</button>
  </div>;
}

/** Pure view of the history; rendered in tests without requests. */
export function RankedReportsView({ data, filters, busy, onFilter, onPage, returnTo }) {
  const filtered = filters.userId ? accountName(data.items[0]?.reported) : null;
  return <>
    <section className="op-card rr-filters">
      <label className="rr-filter"><span>{translate('manager.reports.reason')}</span>
        <select value={filters.reason} disabled={busy} onChange={event => onFilter('motivo', event.target.value)}>
          <option value="">{translate('manager.reports.allReasons')}</option>
          {REPORT_REASON_IDS.map(id => <option key={id} value={id}>{reasonLabel(id)}</option>)}
        </select></label>
      <label className="rr-filter"><span>{translate('manager.reports.period')}</span>
        <select value={filters.days ?? 'all'} disabled={busy} onChange={event => onFilter('periodo', event.target.value)}>
          {REPORT_PERIODS.map(days => <option key={days} value={days}>{periodLabel(days)}</option>)}
          <option value="all">{periodLabel(null)}</option>
        </select></label>
    </section>
    {filters.userId && <p className="rr-player-filter">{translate('manager.reports.playerFilter', { name: filtered })}{' '}
      <button className="op-text-button" onClick={() => onFilter('jugador', '')}>{translate('manager.reports.clearPlayer')}</button></p>}
    <div className={filters.userId ? 'rr-grid is-single' : 'rr-grid'}>
      {!filters.userId && <section className="op-card rr-top"><h2>{translate('manager.reports.topTitle')}</h2>
        <p className="muted">{translate('manager.reports.topHint')}</p>
        <DataTable rows={data.top.map(row => ({ ...row, id: row.user.id }))} empty={translate('manager.reports.topEmpty')} emptyDetail={periodLabel(filters.days)} columns={[
          { key: 'user', title: translate('manager.reports.player'), render: row => <AccountCell account={row.user} returnTo={returnTo} /> },
          { key: 'reports', title: translate('manager.reports.count'), render: row => <button className="op-text-button rr-count" onClick={() => onFilter('jugador', row.user.id)}>{formatCount(row.reports)}</button> },
          { key: 'reporters', title: translate('manager.reports.reporters'), render: row => formatCount(row.reporters) },
          { key: 'last_at', title: translate('manager.reports.last'), render: row => dateTime(row.last_at) },
        ]} /></section>}
      <section className="op-card rr-history"><h2>{translate('manager.reports.historyTitle')}</h2>
        <p className="muted">{translate('manager.reports.total', { count: formatCount(data.total) })} · {periodLabel(filters.days)}</p>
        <ReportTable rows={data.items} returnTo={returnTo} showReported={!filters.userId}
          empty={translate('manager.reports.empty')} emptyDetail={translate('manager.reports.emptyDetail')} />
        <ReportPager page={data} busy={busy} onPage={onPage} /></section>
    </div>
  </>;
}

export default function RankedReportsPage() {
  const { me } = useApp(), allowed = canManageRanked(me);
  const [params, setParams] = useSearchParams();
  const filters = {
    reason: reportsReason(params.get('motivo')), days: reportsDays(params.get('periodo')),
    userId: managerUserId(params.get('jugador'))?.toLowerCase() || null, offset: reportsOffset(params.get('offset')),
  };
  const query = reportsQuery(filters).toString();
  const requestKey = JSON.stringify([me?.id, me?.ctp_user_id, me?.ctp_role, query]);
  const { data: loaded, loading, error, reload } = useData(async () => {
    if (!allowed) return null;
    return { ...(await api.get(`/operations/ranked/reports?${query}`)), request_key: requestKey };
  }, [requestKey, allowed]);
  const data = loaded?.request_key === requestKey ? loaded : null;
  const set = (key, value) => setParams(previous => {
    const next = new URLSearchParams(previous);
    value ? next.set(key, String(value)) : next.delete(key);
    if (key !== 'offset') next.delete('offset');
    return next;
  });
  if (!allowed) return <Navigate to="/operaciones/jornada" replace />;
  // A CTP backend without 463 rejects the unknown action instead of answering.
  const unsupported = error?.status === 422;
  return <div className="page wide op-page rr-page">
    <header className="op-heading"><div><div className="op-eyebrow"><Flag size={15} /> {translate('manager.reports.eyebrow')}</div>
      <h1>{translate('manager.reports.title')}</h1><p>{translate('manager.reports.description')}</p></div>
      <div className="op-actions"><button className="btn" disabled={loading} onClick={reload}><RefreshCw size={15} /> {translate('manager.reports.refresh')}</button></div>
    </header>
    {unsupported ? <Empty title={translate('manager.reports.title')}>{translate('manager.reports.unsupported')}</Empty>
      : error && <div className="op-error" role="alert"><span>{error.message}</span>
        <button className="btn" disabled={loading} onClick={reload}>{translate('manager.reports.retry')}</button></div>}
    {loading && !data && <div className="op-loading" role="status"><Spinner /> {translate('manager.reports.loading')}</div>}
    {data && <RankedReportsView data={data} filters={filters} busy={loading} onFilter={set}
      onPage={value => set('offset', value || '')} returnTo={`/ranked/reportes${params.size ? `?${params}` : ''}`} />}
  </div>;
}
