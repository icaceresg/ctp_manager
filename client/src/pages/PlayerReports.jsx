import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useData } from '../context.jsx';
import { Spinner } from '../components/ui.jsx';
import { Empty } from '../operations/ui.jsx';
import { dateTime } from '../operations/model.js';
import { translate } from '../i18n/runtime.js';
import { AccountCell, ReportPager, ReportTable } from './RankedReportsPage.jsx';
import { REPORT_PAGE_SIZE, formatCount, reasonLabel, reasonRows, reportsOffset } from './rankedReportsModel.js';
import './ranked-reports.css';

const Metric = ({ label, value }) => <div className="op-metric"><span>{label}</span><strong>{formatCount(value)}</strong></div>;

/** Pure view of one account's reports (CTP 463); rendered in tests without requests. */
export function PlayerReportsView({ data, busy, onPage, returnTo }) {
  const { received, made, linked } = data;
  const reasons = reasonRows(received.by_reason);
  return <div className="rr-player">
    <section className="op-card">
      <div className="op-section-title"><div><h2>{translate('manager.reports.receivedTitle')}</h2>
        {received.total > 0 && <p className="muted">{translate('manager.reports.span', { first: dateTime(received.first_at), last: dateTime(received.last_at) })}</p>}</div>
        <Link className="btn sm" to={`/ranked/reportes?jugador=${data.user.id}&periodo=all`}>{translate('manager.reports.openHistory')}</Link></div>
      <div className="op-metrics">
        <Metric label={translate('manager.reports.metricTotal')} value={received.total} />
        <Metric label={translate('manager.reports.period30')} value={received.last_30_days} />
        <Metric label={translate('manager.reports.reporters')} value={received.reporters} />
        <Metric label={translate('manager.reports.metricMatches')} value={received.matches} />
      </div>
      {reasons.length > 0 && <div className="rr-reasons"><span className="muted">{translate('manager.reports.byReason')}</span>
        {reasons.map(row => <span key={row.id} className="rr-chip">{reasonLabel(row.id)} · {formatCount(row.count)}</span>)}</div>}
      <ReportTable rows={received.items} returnTo={returnTo} showReported={false}
        empty={translate('manager.reports.receivedEmpty')} emptyDetail={translate('manager.reports.emptyDetail')} />
      <ReportPager page={received} busy={busy} onPage={value => onPage('received_offset', value)} />
    </section>
    <section className="op-card rr-linked"><h2>{translate('manager.reports.linkedTitle')}</h2>
      {!linked.available ? <p className="muted">{translate('manager.reports.linkedHidden')}</p>
        : !linked.accounts.length ? <p className="muted">{translate('manager.reports.linkedNone')}</p> : <>
          <p className="muted">{translate('manager.reports.linkedDescription')}</p>
          <ul className="rr-linked-accounts">{linked.accounts.map(row => <li key={row.user.id}>
            <AccountCell account={row.user} returnTo={returnTo} />
            <span className="muted">{row.relation === 'deleted' ? translate('manager.reports.relationDeleted', { date: dateTime(row.deleted_at) }) : translate('manager.reports.relationCurrent')}</span>
            <strong>{translate('manager.reports.count')}: {formatCount(row.reports)}</strong>
          </li>)}</ul>
          <p>{translate('manager.reports.linkedTotal', { total: formatCount(linked.total) })}{linked.total > linked.items.length ? ` ${translate('manager.reports.linkedShown')}` : ''}</p>
          <ReportTable rows={linked.items} returnTo={returnTo} empty={translate('manager.reports.empty')} emptyDetail={translate('manager.reports.emptyDetail')} />
        </>}
    </section>
    <section className="op-card"><h2>{translate('manager.reports.madeTitle')}</h2>
      <p className="muted">{translate('manager.reports.madeSummary', { total: formatCount(made.total), recent: formatCount(made.last_30_days) })}</p>
      <ReportTable rows={made.items} returnTo={returnTo} showReporter={false}
        empty={translate('manager.reports.madeEmpty')} emptyDetail={translate('manager.reports.emptyDetail')} />
      <ReportPager page={made} busy={busy} onPage={value => onPage('made_offset', value)} />
    </section>
  </div>;
}

/** "Reportes" tab of the player ficha. */
export default function PlayerReports({ userId, returnTo }) {
  const [params, setParams] = useSearchParams();
  const query = new URLSearchParams({ limit: String(REPORT_PAGE_SIZE), received_offset: String(reportsOffset(params.get('received_offset'))),
    made_offset: String(reportsOffset(params.get('made_offset'))) }).toString();
  const requestKey = JSON.stringify([userId, query]);
  const { data: loaded, loading, error, reload } = useData(async () => ({
    ...(await api.get(`/players/${encodeURIComponent(userId)}/reports?${query}`)), request_key: requestKey,
  }), [requestKey]);
  const data = loaded?.request_key === requestKey ? loaded : null;
  const page = (name, value) => setParams(previous => {
    const next = new URLSearchParams(previous);
    value ? next.set(name, String(value)) : next.delete(name);
    return next;
  });
  // A CTP backend without 463 rejects the unknown action instead of answering.
  if (error?.status === 422) return <section className="op-card"><Empty title={translate('manager.reports.tab')}>{translate('manager.reports.unsupported')}</Empty></section>;
  return <>
    {error && <div className="op-error" role="alert"><span>{error.message}</span>
      <button className="btn" disabled={loading} onClick={reload}>{translate('manager.reports.retry')}</button></div>}
    {loading && !data && <div className="op-loading" role="status"><Spinner /> {translate('manager.reports.loading')}</div>}
    {data && <PlayerReportsView data={data} busy={loading} onPage={page} returnTo={returnTo} />}
  </>;
}
