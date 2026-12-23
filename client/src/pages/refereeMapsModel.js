// Lógica de «Resultados por mapa», sin interfaz para poder probarla.

export const MODE_LABELS = { Hardpoint: 'Punto caliente', 'Search & Destroy': 'Buscar y destruir', Hijack: 'Hackeo' };
export const modeLabel = mode => MODE_LABELS[mode] || mode || 'Modo por confirmar';
export const winsNeeded = bestOf => Math.floor(Number(bestOf) / 2) + 1;

export function series(match) {
  const a = match.maps.filter(map => map.a > map.b).length, b = match.maps.length - a;
  return { a, b, decided: Math.max(a, b) >= winsNeeded(match.bestOf) };
}

// Lo mismo que usa la web para dejar de enseñar un partido como «en juego».
const PLAY_WINDOW_MS = 6 * 3600_000;

/** Lo que se está jugando, lo que espera resultado oficial, lo que aún no ha empezado y lo que quedó sin resultado otro día. */
export function matchStage(match, now) {
  const start = Date.parse(match.scheduledAt ?? '');
  if (Number.isFinite(start) && now - start >= PLAY_WINDOW_MS) return 'old';
  if (series(match).decided || match.resultStatus !== 'none') return 'closing';
  return match.maps.length || start <= now ? 'playing' : 'later';
}

export function phaseLabel(match) {
  if (match.phase === 'grupos') return `Grupo ${match.group || ''}`.trim() + (match.round ? ` · Jornada ${match.round}` : '');
  if (match.third) return 'Tercer puesto';
  const left = Number(match.rounds) - Number(match.round);
  return ['Final', 'Semifinal', 'Cuartos', 'Octavos', 'Dieciseisavos'][left] || `Ronda ${match.round}`;
}

/** Ayuda y límites de cada modo; la base vuelve a comprobarlos. */
export function scoreHint(mode) {
  if (mode === 'Hardpoint') return 'Hasta 250 puntos.';
  if (mode === 'Search & Destroy') return 'Gana quien llega a 6 rondas.';
  return 'Pon los puntos con los que ha acabado el mapa.';
}
export function scoreProblem(mode, a, b) {
  if (!/^\d{1,4}$/.test(String(a)) || !/^\d{1,4}$/.test(String(b))) return 'Pon los puntos de los dos equipos.';
  const x = Number(a), y = Number(b), top = Math.max(x, y);
  if (x === y) return 'No puede haber empate.';
  if (mode === 'Hardpoint' && top > 250) return 'En Punto caliente el máximo son 250.';
  if (mode === 'Search & Destroy' && top !== 6) return 'En Buscar y destruir el ganador tiene que tener 6.';
  return top > 1000 ? 'Revisa los puntos: son demasiados.' : '';
}

/** Mapas que se pueden elegir cuando el partido no tiene picks. */
export function mapChoices(board, match, slot) {
  if (slot?.map) return [];
  const pools = board.pools?.[match.gameId] || {};
  return slot?.mode ? pools[slot.mode] || [] : [...new Set(Object.values(pools).flat())].sort();
}

/** El mapa que toca apuntar ahora, o nada si la serie ya está decidida o el partido tiene resultado. */
export function nextSlot(match) {
  if (series(match).decided || match.resultStatus !== 'none') return null;
  return match.slots?.find(slot => slot.n === match.maps.length + 1) || null;
}

export function officialResultPath(match) {
  const { a, b } = series(match);
  return `/operaciones/torneos/${encodeURIComponent(match.tournamentId)}/partidos/${encodeURIComponent(match.id)}?resultado=${a}-${b}`;
}

/** Resultado propuesto en el enlace; solo si es posible en esa serie. */
export function suggestedResult(value, bestOf) {
  const parts = /^(\d)-(\d)$/.exec(value || '');
  if (!parts) return null;
  const a = Number(parts[1]), b = Number(parts[2]), wins = winsNeeded(bestOf);
  return Math.max(a, b) === wins && Math.min(a, b) < wins ? [a, b] : null;
}
