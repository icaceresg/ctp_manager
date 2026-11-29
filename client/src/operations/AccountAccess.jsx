import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyRound, Lock, RefreshCw, Unlock } from 'lucide-react';
import { api } from '../api.js';
import { Spinner } from '../components/ui.jsx';
import { dateTime } from './model.js';
import { remainingLabel } from './sanctionsModel.js';

export const ACCESS_SOURCE_LABELS = Object.freeze({ sanction: 'Suspensión', ranked_ban: 'Bloqueo de Ranked', login_ban: 'Bloqueo de acceso' });
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/** Pure view of an account's sign-in state (CTP migration 462); rendered in tests without requests. */
export function AccountAccessView({ state, now, writable, blocked, onBan, onUnban, onRetry }) {
  if (state.status === 'loading') return <section className="sx-access" aria-busy="true"><Spinner size={16} /> Consultando el acceso a CTP…</section>;
  if (state.status === 'unsupported') return <section className="sx-access is-muted"><KeyRound size={15} /> El bloqueo de acceso estará disponible cuando CTP publique la migración 462.</section>;
  if (state.status === 'error') return <section className="sx-access" role="alert"><span>{state.message}</span>
    <button className="btn sm" onClick={onRetry}><RefreshCw size={13} /> Reintentar</button></section>;
  const access = state.access;
  const until = access.banned_until ? Date.parse(access.banned_until) : NaN;
  const banned = Number.isFinite(until) && until > now;
  return <section className={`sx-access${banned ? ' is-banned' : ''}`}>
    <div className="sx-access-state">
      {banned ? <><Lock size={15} /><span><strong>Acceso a CTP bloqueado</strong> hasta {dateTime(access.banned_until)} · le quedan {remainingLabel(until - now)}</span></>
        : <><Unlock size={15} /><span>{access.deleted ? 'Cuenta cerrada: no puede iniciar sesión.' : 'Puede iniciar sesión en CTP.'}</span></>}
      {!access.deleted && <div className="op-actions">
        {banned ? <button className="btn" disabled={!writable} onClick={onUnban}><Unlock size={15} /> Restaurar acceso</button>
          : <button className="btn danger" disabled={!writable || blocked || access.staff} onClick={onBan}><Lock size={15} /> Bloquear acceso</button>}
      </div>}
    </div>
    {access.inherited.length > 0 && <div className="sx-access-chain">
      <p><strong>Heredó {plural(access.inherited.length, 'medida', 'medidas')}</strong> de una cuenta eliminada con el mismo Activision ID:</p>
      <ul>{access.inherited.map(item => <li key={`${item.source}-${item.user_id}-${item.created_at}`}>{ACCESS_SOURCE_LABELS[item.source]} · {dateTime(item.created_at)}</li>)}</ul>
    </div>}
    {access.passed_on.length > 0 && <p className="sx-access-chain">Sus medidas pasaron a {plural(access.passed_on.length, 'cuenta nueva', 'cuentas nuevas')} con el mismo Activision ID.</p>}
  </section>;
}

export default function AccountAccess({ userId, now, writable, blocked, setDialog, user }) {
  const [state, setState] = useState({ status: 'loading' });
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const current = ++sequence.current;
    setState({ status: 'loading' });
    try {
      const access = await api.get(`/operations/discipline/users/${encodeURIComponent(userId)}/access`);
      if (current === sequence.current) setState({ status: 'ready', access });
    } catch (error) {
      // A CTP backend without 462 rejects the unknown action instead of answering.
      if (current === sequence.current) setState([400, 422].includes(error.status) ? { status: 'unsupported' } : { status: 'error', message: error.message });
    }
  }, [userId]);
  useEffect(() => { load(); return () => { sequence.current++; }; }, [load]);
  return <AccountAccessView state={state} now={now} writable={writable} blocked={blocked} onRetry={load}
    onBan={() => setDialog({ type: 'access_ban', user, after: load })} onUnban={() => setDialog({ type: 'access_unban', user, after: load })} />;
}
