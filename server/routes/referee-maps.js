import { Router } from 'express';
import { requireAuth, ctpRefereeMaps, HttpError } from '../auth.js';

// Resultados mapa a mapa: el árbitro apunta cada mapa en cuanto acaba y la web de CTP lo enseña «en juego».
// Solo admins y árbitros (lo comprueba la base de CTP con la sesión del propio staff). No confirma el resultado oficial.
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const REV = /^[a-f0-9]{32}$/;
const points = value => Number.isSafeInteger(value) && value >= 0 && value <= 1000;

/** Cuerpo del navegador → parámetros de la función de CTP. Sin puntos, retira el último mapa. */
export function mapResultPayload(body) {
  const { matchId, map, rev, scoreA = null, scoreB = null, mapName = null } = body || {};
  if (!UUID.test(String(matchId || '')) || !Number.isSafeInteger(map) || map < 1 || map > 9 || !REV.test(String(rev || '')))
    throw new HttpError(400, 'Elige un mapa del partido.');
  const clear = scoreA === null && scoreB === null;
  if (!clear && (!points(scoreA) || !points(scoreB) || scoreA === scoreB)) throw new HttpError(400, 'Pon los puntos de los dos equipos. No puede haber empate.');
  if (mapName !== null && (typeof mapName !== 'string' || !mapName.trim() || mapName.length > 80)) throw new HttpError(400, 'Elige un mapa de la lista.');
  return { p_match_id: matchId, p_map: map, p_rev: rev, p_score_a: scoreA, p_score_b: scoreB, p_map_name: clear ? null : mapName };
}

export const refereeMapsRouter = Router();
const wrap = handler => async (req, res, next) => { try { res.json(await handler(req)); } catch (error) { next(error); } };
refereeMapsRouter.get('/operations/referee-maps', requireAuth, wrap(req => ctpRefereeMaps(req, 'referee_map_results_board', {})));
refereeMapsRouter.post('/operations/referee-maps', requireAuth, wrap(req => ctpRefereeMaps(req, 'referee_map_result_save', mapResultPayload(req.body))));
