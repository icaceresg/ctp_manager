import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Pencil, Radio, RefreshCw, Trophy, Undo2 } from 'lucide-react';
import { api } from '../api.js';
import { LoadError, Spinner } from '../components/ui.jsx';
import { mapChoices, matchStage, modeLabel, nextSlot, officialResultPath, phaseLabel, scoreHint, scoreProblem, series } from './refereeMapsModel.js';
import './referee-maps.css';

const STAGES = [['playing', 'En juego'], ['closing', 'Falta el resultado oficial'], ['later', 'Todavía no han empezado'], ['old', 'Sin resultado de otros días']];
const clock = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', weekday: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Resultados por mapa: el árbitro apunta cada mapa en cuanto acaba, desde el móvil, y la web lo enseña
 * como serie «en juego». No da el resultado oficial: eso sigue en la página del partido.
 */
export function RefereeMapsPage() {
  const [board, setBoard] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null);
  const [query, setQuery] = useState('');
  const revision = useRef(0), sending = useRef(false);

  const load = useCallback(async () => {
    const current = ++revision.current;
    try {
      const data = await api.get('/operations/referee-maps');
      if (current === revision.current) { setBoard(data); setError(null); }
    } catch (failure) { if (current === revision.current) setError(failure); }
  }, []);

  useEffect(() => {
    load();
    const refresh = () => { if (document.visibilityState === 'visible' && !sending.current) load(); };
    const timer = setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); revision.current++; };
  }, [load]);

  /** Devuelve true si ha entrado; si no, deja lo escrito para que se corrija. */
  async function save(match, body, done) {
    if (sending.current) return false;
    sending.current = true; setBusy(match.id); setNotice(null);
    revision.current++;
    try {
      setBoard(await api.post('/operations/referee-maps', { matchId: match.id, rev: match.rev, ...body }));
      setError(null); setNotice({ id: match.id, text: done });
      return true;
    } catch (failure) {
      setNotice({ id: match.id, text: failure.message, bad: true });
      void load();
      return false;
    } finally { sending.current = false; setBusy(''); }
  }

  const matches = board?.matches || [];
  const now = Date.parse(board?.now) || Date.now();
  const shown = useMemo(() => {
    const text = query.trim().toLocaleLowerCase('es');
    return text ? matches.filter(match => `${match.a} ${match.b} ${match.tournament} ${phaseLabel(match)}`.toLocaleLowerCase('es').includes(text)) : matches;
  }, [matches, query]);

  if (!board && error) return <div className="page"><h1>Resultados por mapa</h1><LoadError error={error} onRetry={load} busy={false} /></div>;
  if (!board) return <div className="page"><Spinner /></div>;

  return (
    <div className="page referee-maps">
      <div className="page-header">
        <div>
          <h1>Resultados por mapa</h1>
          <p>Apunta cada mapa en cuanto acabe. Sale en la web al momento como partido en juego.</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={16} /> Actualizar</button>
      </div>
      {error && <p className="referee-maps__alert" role="alert">No se ha podido actualizar: {error.message}</p>}
      {matches.length > 6 && <input type="search" className="referee-maps__search" value={query} onChange={event => setQuery(event.target.value)}
        placeholder="Buscar equipo o grupo" aria-label="Buscar equipo o grupo" />}
      {!matches.length && <section className="card card-body"><p>No hay partidos sin resultado en los torneos en curso. En cuanto empiece uno, aparece aquí solo.</p></section>}
      {!!matches.length && !shown.length && <p className="muted">Ningún partido coincide con la búsqueda.</p>}
      {STAGES.map(([stage, title]) => {
        // El que se está emitiendo ya se ve en el directo: va el último de su grupo.
        const items = shown.filter(match => matchStage(match, now) === stage).sort((x, y) => Number(x.onAir) - Number(y.onAir));
        if (!items.length) return null;
        const cards = <div className="referee-maps__grid">
          {items.map(match => <MatchCard key={match.id} board={board} match={match} started={stage === 'playing'} busy={busy === match.id} locked={Boolean(busy)}
            notice={notice?.id === match.id ? notice : null} save={save} />)}
        </div>;
        return stage === 'old' && shown.length > items.length
          ? <details key={stage} className="referee-maps__stage"><summary>{title} <span>{items.length}</span></summary>{cards}</details>
          : <section key={stage} className="referee-maps__stage" aria-label={title}><h2>{title} <span>{items.length}</span></h2>{cards}</section>;
      })}
    </div>
  );
}

function MatchCard({ board, match, started, busy, locked, notice, save }) {
  const [editing, setEditing] = useState(null), [removing, setRemoving] = useState(false), [opened, setOpened] = useState(false);
  const score = series(match), next = nextSlot(match), last = match.maps.length;
  const editable = !match.own && match.resultStatus === 'none';
  const reported = match.resultStatus !== 'none';
  const remove = async () => {
    const map = match.maps[last - 1];
    if (await save(match, { map: map.n }, `Mapa ${map.n} borrado.`)) setRemoving(false);
  };
  return (
    <article className="card referee-maps__match" aria-busy={busy}>
      <header>
        <small>{match.tournament} · {phaseLabel(match)} · mejor de {match.bestOf}{match.scheduledAt ? ` · ${clock.format(new Date(match.scheduledAt))}` : ''}</small>
        {match.onAir && <span className="referee-maps__air"><Radio size={13} aria-hidden="true" /> En directo</span>}
      </header>
      <div className="referee-maps__series">
        <strong>{match.a}</strong>
        <span aria-label={`${match.a} ${score.a}, ${match.b} ${score.b}`}><b className={score.a > score.b ? 'is-ahead' : ''}>{score.a}</b> – <b className={score.b > score.a ? 'is-ahead' : ''}>{score.b}</b></span>
        <strong>{match.b}</strong>
      </div>

      {last > 0 && <ol className="referee-maps__done">
        {match.maps.map(map => editing === map.n
          ? <li key={map.n} className="is-editing"><MapForm key={`${match.id}:${map.n}:${match.rev}`} board={board} match={match} slot={match.slots.find(slot => slot.n === map.n)} current={map} locked={locked} busy={busy}
            onCancel={() => setEditing(null)} onSave={async body => { if (await save(match, { map: map.n, ...body }, `Mapa ${map.n} corregido.`)) setEditing(null); }} /></li>
          : <li key={map.n}>
            <span><strong>{map.map || `Mapa ${map.n}`}</strong><small>{map.map ? `Mapa ${map.n} · ` : ''}{modeLabel(map.mode)}{map.by ? ` · ${map.by}` : ''}</small></span>
            <span className="referee-maps__points"><b className={map.a > map.b ? 'is-ahead' : ''}>{map.a}</b>–<b className={map.b > map.a ? 'is-ahead' : ''}>{map.b}</b></span>
            {editable && <button type="button" className="btn ghost icon" disabled={locked} onClick={() => { setEditing(map.n); setRemoving(false); }} aria-label={`Corregir el mapa ${map.n}`}><Pencil size={16} /></button>}
          </li>)}
      </ol>}

      {match.own ? <p className="referee-maps__why">Juegas en este partido: tiene que apuntarlo otro árbitro.</p>
        : reported ? <p className="referee-maps__why">Este partido ya tiene un resultado enviado por los equipos. Revísalo para confirmarlo.</p>
        : next && editing === null && !started && !opened ? <button type="button" className="btn block" disabled={locked} onClick={() => setOpened(true)}>Apuntar el mapa {next.n}</button>
        : next && editing === null && <MapForm key={`${match.id}:${next.n}`} board={board} match={match} slot={next} locked={locked} busy={busy}
          onSave={body => save(match, { map: next.n, ...body }, `Mapa ${next.n} apuntado. Ya sale en la web.`)} />}

      {notice && <p role={notice.bad ? 'alert' : 'status'} className={notice.bad ? 'referee-maps__alert' : 'referee-maps__ok'}>{notice.text}</p>}

      {!match.own && (score.decided || reported) && <div className="referee-maps__official">
        {score.decided && <p>Serie decidida: gana {score.a > score.b ? match.a : match.b}. En la web sale como «por confirmar» hasta que des el resultado oficial.</p>}
        <Link className="btn primary block" to={score.decided ? officialResultPath(match) : officialResultPath(match).split('?')[0]}>
          <Trophy size={17} aria-hidden="true" /> {score.decided ? `Dar resultado oficial ${score.a}–${score.b}` : 'Revisar el resultado'}</Link>
      </div>}

      {editable && last > 0 && editing === null && (removing
        ? <div className="referee-maps__remove"><span>¿Borrar el mapa {last}?</span>
          <button type="button" className="btn danger" disabled={locked} onClick={remove}>Borrar</button>
          <button type="button" className="btn ghost" disabled={locked} onClick={() => setRemoving(false)}>No</button></div>
        : <button type="button" className="btn ghost sm referee-maps__undo" disabled={locked} onClick={() => setRemoving(true)}><Undo2 size={15} /> Borrar el último mapa</button>)}
    </article>
  );
}

function MapForm({ board, match, slot, current, locked, busy, onSave, onCancel }) {
  const [a, setA] = useState(current ? String(current.a) : ''), [b, setB] = useState(current ? String(current.b) : '');
  const [name, setName] = useState(current?.map || '');
  const [tried, setTried] = useState(false);
  const choices = mapChoices(board, match, slot);
  const problem = scoreProblem(slot?.mode, a, b) || (choices.length && !name ? 'Elige el mapa.' : '');
  const winner = problem ? '' : Number(a) > Number(b) ? match.a : match.b;
  const digits = set => event => set(event.target.value.replace(/\D/g, '').slice(0, 4));
  const submit = event => {
    event.preventDefault(); setTried(true);
    if (!problem && !locked) void onSave({ scoreA: Number(a), scoreB: Number(b), ...(choices.length ? { mapName: name } : {}) });
  };
  return (
    <form className="referee-maps__form" onSubmit={submit} noValidate>
      <p className="referee-maps__slot"><strong>Mapa {slot.n}{slot.map ? ` · ${slot.map}` : ''}</strong><small>{modeLabel(slot.mode)}</small></p>
      {choices.length > 0 && <label className="referee-maps__pick"><span>Mapa</span>
        <select value={name} disabled={locked} onChange={event => setName(event.target.value)}>
          <option value="">Elige el mapa</option>{choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
        </select></label>}
      <div className="referee-maps__inputs">
        <label><span>{match.a}</span><input type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="off" enterKeyHint="next" value={a} disabled={locked} onChange={digits(setA)} /></label>
        <label><span>{match.b}</span><input type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="off" enterKeyHint="done" value={b} disabled={locked} onChange={digits(setB)} /></label>
      </div>
      <p className={tried && problem ? 'referee-maps__alert' : 'referee-maps__hint'} aria-live="polite">{tried && problem ? problem : winner ? `Gana ${winner}.` : scoreHint(slot.mode)}</p>
      <div className="referee-maps__send">
        <button type="submit" className="btn primary" disabled={locked}>{busy ? <Spinner /> : <Check size={17} aria-hidden="true" />} {current ? 'Guardar corrección' : `Guardar mapa ${slot.n}`}</button>
        {onCancel && <button type="button" className="btn ghost" disabled={locked} onClick={onCancel}>Cancelar</button>}
      </div>
    </form>
  );
}
