import {HttpError} from './auth.js';
import {canManageRanked} from '../shared/access.js';
import {rankedReportsQuery,rankedReportsResponse} from './ranked-reports-contract.js';

/** Ranked report history (CTP 463) over the caller's signed bridge and current-actor authorization. */
export function createRankedReportsReader({request,actorFor}){
 if(typeof request!=='function'||typeof actorFor!=='function')throw new TypeError('Ranked reports require the existing bridge and actor resolver.');
 return async function readRankedReports(currentUser,rawQuery){
  if(!canManageRanked(currentUser))throw new HttpError(403,'Solo el staff autorizado puede consultar los reportes de Ranked.');
  const query=rankedReportsQuery(rawQuery),actor_id=await actorFor(currentUser);
  if(typeof actor_id!=='string'||!/^[A-Za-z0-9._:@-]{1,100}$/.test(actor_id))throw new HttpError(403,'El operador de CTP no está autorizado.');
  return rankedReportsResponse(await request({action:'ranked_reports',actor_id,query}),query);
 };
}
