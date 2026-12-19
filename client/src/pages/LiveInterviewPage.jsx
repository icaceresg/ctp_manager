import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Radio, RefreshCw, UserRound, X } from 'lucide-react';
import { api } from '../api.js';
import { LoadError, Spinner } from '../components/ui.jsx';

/**
 * Entrevista del directo: muestra el partido que está en emisión y deja a admins y árbitros
 * elegir un jugador de cada equipo. El directo rellena solo los invitados 1 y 2 (nombre y escudo),
 * avisa al jugador en la sala del partido y le abre el canal REC de Discord.
 */
export function LiveInterviewPage() {
  const [board, setBoard] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const revision = useRef(0);

  const load = useCallback(async () => {
    const current = ++revision.current;
    try {
      const data = await api.get('/operations/live-interview');
      if (current === revision.current) { setBoard(data); setError(null); }
    } catch (failure) { if (current === revision.current) setError(failure); }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 15000);
    return () => { clearInterval(timer); revision.current++; };
  }, [load]);

  async function pick(side, userId) {
    if (busy || !board?.matchId) return;
    setBusy(side); setNotice('');
    revision.current++;
    try {
      const data = await api.post('/operations/live-interview/pick', { matchId: board.matchId, side, userId });
      setBoard(data);
      setNotice(userId ? 'Elegido. El directo lo llama en la sala del partido y le abre el canal REC de Discord.' : 'Invitado quitado.');
    } catch (failure) { setNotice(failure.message); load(); }
    finally { setBusy(''); }
  }

  if (!board && error) return <div className="page"><h1>Entrevista en directo</h1><LoadError error={error} onRetry={load} busy={false} /></div>;
  if (!board) return <div className="page"><Spinner /></div>;

  return (
    <div className="page" style={{ maxWidth: 1080 }}>
      <div className="page-header">
        <div>
          <h1>Entrevista en directo</h1>
          <p className="muted">Elige un jugador de cada equipo para la entrevista. El directo lo muestra con su nombre y escudo, le avisa en la sala del partido y le abre el canal REC de Discord.</p>
        </div>
        <button type="button" className="btn ghost" onClick={load} aria-label="Actualizar"><RefreshCw size={16} /> Actualizar</button>
      </div>

      {!board.live ? (
        <section className="card" style={{ padding: 24 }}>
          <p><Radio size={16} style={{ verticalAlign: '-3px' }} /> Ahora mismo no hay ningún partido en directo. En cuanto la realización elija uno, aparece aquí solo.</p>
        </section>
      ) : (
        <>
          <section className="card" style={{ padding: '14px 18px', marginBottom: 16 }}>
            <strong><Radio size={16} style={{ verticalAlign: '-3px', color: '#e5484d' }} /> En directo:</strong>{' '}
            {board.sides?.a?.name || 'Equipo A'} contra {board.sides?.b?.name || 'Equipo B'}
            {board.tournament ? <span className="muted"> · {board.tournament}</span> : null}
          </section>
          {notice && <p role="status" className="muted" style={{ marginBottom: 12 }}>{notice}</p>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
            {['a', 'b'].map((side, index) => {
              const team = board.sides?.[side] || { name: '', players: [] };
              const chosen = board.picks?.[side];
              return (
                <section key={side} className="card" style={{ padding: 18 }} aria-label={`Invitado ${index + 1}`}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                    <Mic size={18} />
                    <h2 style={{ margin: 0, fontSize: 18 }}>Invitado {index + 1} · {team.name || (side === 'a' ? 'Equipo A' : 'Equipo B')}</h2>
                  </div>
                  {chosen ? (
                    <p style={{ marginTop: 0 }}>Elegido: <strong>{chosen.username}</strong>{chosen.by ? <span className="muted"> · por {chosen.by}</span> : null}</p>
                  ) : <p className="muted" style={{ marginTop: 0 }}>Sin elegir.</p>}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {(team.players || []).map(player => {
                      const selected = chosen?.userId === player.id;
                      return (
                        <button key={player.id} type="button" className={selected ? 'btn primary' : 'btn ghost'} disabled={!!busy}
                          aria-pressed={selected} onClick={() => pick(side, selected ? null : player.id)} style={{ justifyContent: 'flex-start' }}>
                          {selected ? <X size={16} /> : <UserRound size={16} />}
                          {player.gamertag || player.username}{player.gamertag && player.gamertag !== player.username ? <span className="muted"> @{player.username}</span> : null}
                          {selected ? ' · quitar' : ''}
                        </button>
                      );
                    })}
                    {!(team.players || []).length && <p className="muted">Este equipo no tiene jugadores alineados.</p>}
                  </div>
                </section>
              );
            })}
          </div>
          <p className="muted" style={{ marginTop: 16 }}>Para que le aparezca el aviso en la sala, el equipo del jugador tiene que haber elegido Discord o TeamSpeak en la web. Para entrar en REC necesita tener Discord vinculado a CTP.</p>
        </>
      )}
    </div>
  );
}
