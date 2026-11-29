import { Router } from 'express';
import { allow, requireAdmin, requireAuth } from '../auth.js';
import { getIncidentContext, integrationStatus, sendOperationCommand, syncOperations, getCompetitionData, getOperationHistory, getOfficialMatchDossier, getGuardState, getRankedState, getRankedMonitor, getRankedStatistics, getRankedLobbyDetail, getRankedPlayerDiscipline, sendRankedLobbyChat, decideRankedLobby, banRankedPlayer, getClubCandidates, getProViewState } from '../integration.js';
import { canManageRanked } from '../../shared/access.js';
import { getCommand, prepareGuardCommand, prepareRankedCommand, prepareManualClubCommand, prepareProViewCommand } from '../operations.js';
import { PRO_VIEW_ACTION } from '../pro-view-contract.js';
import { GUARD_ACTIONS, guardReadOptions } from '../guard-contract.js';
import { HttpError } from '../auth.js';
import { getChallengeWorkspace, getPlayerWorkspace, getRankedReports, resolveChallenge } from '../integration.js';
import { getCaseData,getOfficialIncident,getTicketThread,ticketAction,getDisciplineOverview,getDisciplineUsers,getDisciplineHistory,writeDiscipline,getDisciplineAccess,writeDisciplineAccess } from '../integration.js';
import { prepareCaseCommand } from '../operations.js';
import { tournamentArbitrationService, tournamentLiveMatchService, tournamentLiveService, tournamentRegistrationRoster, tournamentScenarioService } from '../integration.js';
import { getPlayerLiveDirectory } from '../integration.js';
import { PLAYER_LIVE_SECTIONS } from '../player-live-contract.js';

export const integrationRouter = Router();
integrationRouter.get('/operations/player-live', requireAuth, allow(...PLAYER_LIVE_SECTIONS), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await getPlayerLiveDirectory(req.user));
});
const requireRanked=(req,res,next)=>canManageRanked(req.user)?next():res.status(403).json({error:'La supervisión de Ranked requiere ser administrador o árbitro de CTP.'});
integrationRouter.get('/operations/pro-view', requireAuth, allow('realizacion'), async (req, res) => res.json(await getProViewState(req.user)));
integrationRouter.post('/operations/pro-view/commands', requireAuth, allow('realizacion'), async (req, res) => {
  const state = await getProViewState(req.user);
  res.json(prepareProViewCommand(req.user, req.body || {}, state));
});
integrationRouter.post('/operations/pro-view/commands/:id/send', requireAuth, allow('realizacion'), async (req, res) => {
  const command = getCommand(req.params.id);
  if (command.type !== PRO_VIEW_ACTION || (!req.user.is_admin && command.actor_id !== req.user.id)) throw new HttpError(403, 'Solo puedes enviar tus propias propuestas de Pro View.');
  res.json(await sendOperationCommand(command.id));
});
integrationRouter.get('/operations/matches/:id',requireAuth,allow('operaciones','arbitraje','casters','realizacion'),async(req,res)=>res.json(await getOfficialMatchDossier(req.user,req.params.id)));
integrationRouter.get('/operations/cases',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await getCaseData(req.user,req.query)));
integrationRouter.get('/operations/challenges/:resource', requireAuth, allow('arbitraje'), async (req, res) => {
  res.json(await getChallengeWorkspace(req.user, req.params.resource, req.query));
});
// Staff challenge decisions apply at once in CTP for admins and referees.
integrationRouter.post('/operations/challenges/:id/resolve', requireAuth, allow('arbitraje'), async (req, res) => {
  res.json(await resolveChallenge(req.user, req.params.id, req.body || {}));
});
integrationRouter.get('/operations/incidents/:id',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await getOfficialIncident(req.user,req.params.id)));
// Live tournament corrections apply at once in CTP for admins and referees.
integrationRouter.get('/operations/tournaments/:id/scenarios/:count', requireAuth, allow('operaciones','arbitraje'), async (req, res) => res.json(await tournamentScenarioService(req.user, req.params.id, req.params.count)));
integrationRouter.put('/operations/tournaments/:id/scenarios/:count', requireAuth, requireAdmin, async (req, res) => res.json(await tournamentScenarioService(req.user, req.params.id, req.params.count, req.body || {})));
integrationRouter.get('/operations/tournaments/:id/live',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await tournamentLiveService(req.user,req.params.id)));
integrationRouter.get('/operations/tournaments/:id/live/candidates',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await tournamentLiveService(req.user,req.params.id,null,typeof req.query.query==='string'?req.query.query:'',req.query.eligibleTeams==='1')));
integrationRouter.get('/operations/tournaments/:id/live/registration-roster/:teamId',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await tournamentRegistrationRoster(req.user,req.params.id,req.params.teamId)));
integrationRouter.post('/operations/tournaments/:id/live',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await tournamentLiveService(req.user,req.params.id,req.body||{})));
integrationRouter.get('/operations/tournaments/:id/live/arbitration',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await tournamentArbitrationService(req.user,req.params.id)));
integrationRouter.get('/operations/tournaments/:id/live/matches/:matchId',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await tournamentLiveMatchService(req.user,req.params.id,req.params.matchId)));
integrationRouter.post('/operations/tournaments/:id/live/matches/:matchId',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await tournamentLiveMatchService(req.user,req.params.id,req.params.matchId,req.body||{})));
integrationRouter.post('/operations/cases/commands',requireAuth,allow('arbitraje'),(req,res)=>res.json(prepareCaseCommand(req.user,req.body||{})));
integrationRouter.use('/operations/integration', requireAuth);
integrationRouter.get('/operations/integration', allow('operaciones', 'arbitraje', 'casters', 'realizacion', 'clubes', 'comunicaciones'), (req, res) => res.json(integrationStatus()));
integrationRouter.post('/operations/integration/sync', allow('operaciones'), async (req, res) => res.json(await syncOperations()));
integrationRouter.post('/operations/integration/commands/:id/send', requireAdmin, async (req, res) => res.json(await sendOperationCommand(req.params.id)));
integrationRouter.get('/operations/tickets/:id',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await getTicketThread(req.user,req.params.id)));
integrationRouter.post('/operations/tickets/:id/actions',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await ticketAction(req.user,req.params.id,req.body||{})));
// Sanciones: read straight from CTP; each write is applied by CTP at once.
integrationRouter.get('/operations/discipline/overview',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await getDisciplineOverview(req.user)));
integrationRouter.get('/operations/discipline/users',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await getDisciplineUsers(req.user,req.query)));
integrationRouter.get('/operations/discipline/users/:id',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await getDisciplineHistory(req.user,req.params.id)));
integrationRouter.post('/operations/discipline/sanctions',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await writeDiscipline(req.user,'sanction',null,req.body||{})));
for(const action of ['revoke','review'])integrationRouter.post(`/operations/discipline/sanctions/:id/${action}`,requireAuth,allow('arbitraje'),async(req,res)=>res.json(await writeDiscipline(req.user,action,req.params.id,req.body||{})));
integrationRouter.get('/operations/discipline/users/:id/access',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await getDisciplineAccess(req.user,req.params.id)));
for(const [path,action] of [['ban','access_ban'],['unban','access_unban']])integrationRouter.post(`/operations/discipline/users/:id/access/${path}`,requireAuth,allow('arbitraje'),async(req,res)=>res.json(await writeDisciplineAccess(req.user,action,req.params.id,req.body||{})));
integrationRouter.post('/operations/discipline/bans/:id/lift',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await writeDiscipline(req.user,'lift',req.params.id,req.body||{})));
integrationRouter.get('/operations/incidents/:id/context', requireAuth, allow('arbitraje'), async (req, res) => res.json(await getIncidentContext(req.user, req.params.id, req.query.cursor)));
integrationRouter.get('/operations/competition', requireAuth, allow('operaciones', 'arbitraje'), async (req, res) => res.json(await getCompetitionData(req.user, req.query)));
integrationRouter.get('/operations/history', requireAuth, allow('operaciones', 'arbitraje'), async (req, res) => res.json(await getOperationHistory(req.user, req.query)));
integrationRouter.get('/operations/matches/:id/guard',requireAuth,allow('arbitraje'),async(req,res)=>res.json(await getGuardState(req.user,req.params.id,guardReadOptions(req.query))));
integrationRouter.get('/operations/ranked', requireAuth, requireAdmin, async (req, res) => res.json(await getRankedState(req.user)));
integrationRouter.get('/operations/ranked/monitor', requireAuth, requireRanked, async (req, res) => res.json(await getRankedMonitor(req.user)));
integrationRouter.get('/operations/ranked/statistics', requireAuth, requireRanked, async (req, res) => {
  if (Object.keys(req.query).some(key => key !== 'period')) throw new HttpError(400, 'La consulta de estadísticas no es válida.');
  res.json(await getRankedStatistics(req.user, req.query.period));
});
integrationRouter.get('/operations/ranked/lobbies/:id',requireAuth,requireRanked,async(req,res)=>{
  if(Object.keys(req.query).some(key=>key!=='before'))throw new HttpError(400,'La consulta del chat no es válida.');
  res.json(await getRankedLobbyDetail(req.user,req.params.id,req.query.before));
});
integrationRouter.get('/operations/ranked/lobbies/:id/players/:slot/discipline',requireAuth,allow('arbitraje'),requireRanked,async(req,res)=>{
 res.json(await getRankedPlayerDiscipline(req.user,req.params.id,req.params.slot,req.query));
});
integrationRouter.post('/operations/ranked/lobbies/:id/chat',requireAuth,requireRanked,async(req,res)=>{
 if(Object.keys(req.query).length)throw new HttpError(400,'La solicitud del mensaje no admite parámetros.');
 res.json(await sendRankedLobbyChat(req.user,req.params.id,req.body));
});
integrationRouter.post('/operations/ranked/lobbies/:id/decision',requireAuth,requireRanked,async(req,res)=>{
 if(Object.keys(req.query).length)throw new HttpError(400,'La decisión no admite parámetros.');
 res.json(await decideRankedLobby(req.user,req.params.id,req.body));
});
integrationRouter.post('/operations/ranked/lobbies/:id/ban',requireAuth,requireRanked,async(req,res)=>{
 if(Object.keys(req.query).length)throw new HttpError(400,'El bloqueo no admite parámetros.');
 res.json(await banRankedPlayer(req.user,req.params.id,req.body));
});
integrationRouter.get('/operations/clubs/candidates', requireAuth, requireAdmin, async (req, res) => res.json(await getClubCandidates(req.user, req.query.query)));
integrationRouter.post('/operations/clubs/create', requireAuth, requireAdmin, (req, res) => res.json(prepareManualClubCommand(req.user, req.body)));
integrationRouter.post('/operations/ranked/commands', requireAuth, requireAdmin, async (req, res) => {
  const state = await getRankedState(req.user); res.json(prepareRankedCommand(req.user, req.body, state));
});
integrationRouter.post('/operations/matches/:id/guard/commands',requireAuth,allow('arbitraje'),async(req,res)=>{
 const state=await getGuardState(req.user,req.params.id);
 res.json(prepareGuardCommand(req.user,req.body,state));
});
integrationRouter.post('/operations/guard/commands/:id/send',requireAuth,allow('arbitraje'),async(req,res)=>{
 const command=getCommand(req.params.id);
 if(!GUARD_ACTIONS.includes(command.type)||(!req.user.is_admin&&command.actor_id!==req.user.id))throw new HttpError(403,'Solo puedes enviar tus propias decisiones Guard.');
 res.json(await sendOperationCommand(req.params.id));
});

const playerQuery=(query,keys)=>{
 if(Object.keys(query).some(key=>!keys.includes(key)))throw new HttpError(400,'La consulta de jugadores no es válida.');
 const out={...query};
 for(const key of keys.filter(key=>key==='limit'||key.endsWith('offset'))){
  if(out[key]!==undefined){if(typeof out[key]!=='string'||!/^(0|[1-9][0-9]{0,5})$/.test(out[key]))throw new HttpError(400,'La paginación no es válida.');out[key]=Number(out[key]);}
 }
 return out;
};
integrationRouter.get('/players',requireAuth,requireRanked,async(req,res)=>{
 res.json(await getPlayerWorkspace(req.user,{...playerQuery(req.query,['query','offset','limit']),operation:'search'}));
});
// Ranked report history (CTP 463): the whole history and one account's reports.
const reportQuery=(query,keys)=>{
 const {days,...rest}=query,out=playerQuery(rest,keys.filter(key=>key!=='days'));
 if(days!==undefined){if(!keys.includes('days')||typeof days!=='string'||!/^[1-9][0-9]{0,2}$/.test(days))throw new HttpError(400,'El periodo no es válido.');out.days=Number(days);}
 return out;
};
integrationRouter.get('/operations/ranked/reports',requireAuth,requireRanked,async(req,res)=>{
 res.json(await getRankedReports(req.user,{...reportQuery(req.query,['reason','days','user_id','offset','limit']),operation:'list'}));
});
integrationRouter.get('/players/:userId/reports',requireAuth,requireRanked,async(req,res)=>{
 res.json(await getRankedReports(req.user,{...reportQuery(req.query,['received_offset','made_offset','limit']),operation:'player',user_id:req.params.userId}));
});
integrationRouter.get('/players/:userId',requireAuth,requireRanked,async(req,res)=>{
 res.json(await getPlayerWorkspace(req.user,{...playerQuery(req.query,['limit','results_offset','tickets_offset','sanctions_offset']),operation:'detail',user_id:req.params.userId}));
});
