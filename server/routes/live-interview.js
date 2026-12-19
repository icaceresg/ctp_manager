import { Router } from 'express';
import { requireAuth, ctpLiveInterview, HttpError } from '../auth.js';

// Entrevista del directo: el partido en emisión, sus plantillas y el invitado de cada lado.
// Solo admins y árbitros (lo comprueba la base de CTP con la sesión del propio staff).
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const liveInterviewRouter = Router();
const wrap = handler => async (req, res, next) => { try { res.json(await handler(req)); } catch (error) { next(error); } };
liveInterviewRouter.get('/operations/live-interview', requireAuth, wrap(req => ctpLiveInterview(req, 'live_interview_board', {})));
liveInterviewRouter.post('/operations/live-interview/pick', requireAuth, wrap(req => {
  const { matchId, side, userId } = req.body || {};
  if (!UUID.test(String(matchId || '')) || !['a', 'b'].includes(side) || (userId !== null && !UUID.test(String(userId || ''))))
    throw new HttpError(400, 'Elige un jugador del partido.');
  return ctpLiveInterview(req, 'live_interview_pick', { p_match_id: matchId, p_side: side, p_user_id: userId });
}));
