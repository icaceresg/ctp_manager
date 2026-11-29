import {HttpError} from './auth.js';

// Ranked report history (CTP migration 463, manager_ranked_reports). Read-only.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RANKED_REPORT_REASONS=Object.freeze(['cheating','toxicity','griefing','afk','banned_loadout','exploit','account','other']);
export const RANKED_REPORTS_ERRORS=Object.freeze({
 ranked_reports_forbidden:'No tienes permiso para consultar los reportes de Ranked.',
 ranked_reports_invalid:'La consulta de reportes no es válida.',
 ranked_reports_not_found:'La cuenta no existe en CTP.',
});
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const invalid=()=>{throw new HttpError(400,RANKED_REPORTS_ERRORS.ranked_reports_invalid);};
const incomplete=()=>{throw new HttpError(502,'CTP ha devuelto un historial de reportes incompleto.');};
const integer=(value,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(value)&&value>=0&&value<=max?value:incomplete();
const text=(value,max)=>typeof value==='string'&&value.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)?value:incomplete();
const nullable=(value,clean)=>value===null||value===undefined?null:clean(value);
const id=value=>typeof value==='string'&&UUID.test(value)?value.toLowerCase():incomplete();
const date=value=>typeof value==='string'&&value.length<=40&&Number.isFinite(Date.parse(value))?value:incomplete();
const bool=value=>typeof value==='boolean'?value:incomplete();
const oneOf=(value,values)=>values.includes(value)?value:incomplete();
const rows=(value,max,clean)=>Array.isArray(value)&&value.length<=max?value.map(row=>object(row)?clean(row):incomplete()):incomplete();

/** The two reader operations: the history ('list') and one account ('player'). */
export function rankedReportsQuery(raw={}){
 if(!object(raw))invalid();
 const keys=raw.operation==='list'?['operation','reason','days','user_id','offset','limit']
  :raw.operation==='player'?['operation','user_id','received_offset','made_offset','limit']:invalid();
 if(Object.keys(raw).some(key=>!keys.includes(key)))invalid();
 const out={operation:raw.operation,limit:raw.limit??25};
 if(!Number.isSafeInteger(out.limit)||out.limit<1||out.limit>50)invalid();
 for(const key of keys.filter(key=>key.endsWith('offset'))){out[key]=raw[key]??0;if(!Number.isSafeInteger(out[key])||out[key]<0||out[key]>999999)invalid();}
 const uuid=value=>typeof value==='string'&&UUID.test(value)?value.toLowerCase():invalid();
 if(raw.operation==='list'){
  if(raw.reason!==undefined){if(!RANKED_REPORT_REASONS.includes(raw.reason))invalid();out.reason=raw.reason;}
  if(raw.days!==undefined){if(!Number.isSafeInteger(raw.days)||raw.days<1||raw.days>366)invalid();out.days=raw.days;}
  if(raw.user_id!==undefined)out.user_id=uuid(raw.user_id);
 }else out.user_id=uuid(raw.user_id);
 return out;
}

const account=value=>{if(!object(value))incomplete();return{id:id(value.id),username:nullable(value.username,v=>text(v,100)),closed:bool(value.closed)};};
const report=value=>({id:id(value.id),created_at:date(value.created_at),lobby_id:id(value.lobby_id),reason:oneOf(value.reason,RANKED_REPORT_REASONS),
 details:nullable(value.details,v=>text(v,500)),reporter:account(value.reporter),reported:account(value.reported)});
function page(value,offset,limit,clean){
 if(!object(value)||value.offset!==offset||value.limit!==limit)incomplete();
 const total=integer(value.total),items=rows(value.items,limit,clean);
 if(items.length!==Math.min(limit,Math.max(0,total-offset))||bool(value.has_more)!==(total>offset+limit))incomplete();
 return{total,last_30_days:integer(value.last_30_days),offset,limit,has_more:total>offset+limit,items};
}

/** A whitelist projection of the CTP reply; nothing else is copied. */
export function rankedReportsResponse(value,rawQuery){
 const query=rankedReportsQuery(rawQuery);
 if(!object(value)||value.schema_version!==1||value.operation!==query.operation||!object(value.viewer))incomplete();
 const viewer={can_view_linked:bool(value.viewer.can_view_linked)};
 const base={schema_version:1,operation:query.operation,observed_at:date(value.observed_at),viewer};
 if(query.operation==='list'){
  const filters={reason:query.reason??null,days:query.days??null,user_id:query.user_id??null};
  if(!object(value.filters)||value.filters.reason!==filters.reason||value.filters.days!==filters.days||value.filters.user_id!==filters.user_id
   ||value.offset!==query.offset||value.limit!==query.limit)incomplete();
  const total=integer(value.total),items=rows(value.items,query.limit,report);
  if(items.length!==Math.min(query.limit,Math.max(0,total-query.offset))||bool(value.has_more)!==(total>query.offset+query.limit)
   ||filters.user_id&&items.some(row=>row.reported.id!==filters.user_id))incomplete();
  const top=rows(value.top,10,row=>({user:account(row.user),reports:integer(row.reports),reporters:integer(row.reporters),last_at:date(row.last_at)}));
  if(filters.user_id&&top.length||top.some(row=>row.reporters>row.reports||row.reports>total))incomplete();
  return{...base,filters,offset:query.offset,limit:query.limit,total,has_more:total>query.offset+query.limit,items,top};
 }
 const user=account(value.user);if(user.id!==query.user_id)incomplete();
 if(!object(value.received)||!object(value.made)||!object(value.linked)||!object(value.received.by_reason))incomplete();
 const received={...page(value.received,query.received_offset,query.limit,report),reporters:integer(value.received.reporters),matches:integer(value.received.matches),
  first_at:nullable(value.received.first_at,date),last_at:nullable(value.received.last_at,date),
  by_reason:Object.fromEntries(Object.entries(value.received.by_reason).map(([reason,count])=>[oneOf(reason,RANKED_REPORT_REASONS),integer(count)]))};
 if(received.items.some(row=>row.reported.id!==user.id)||Object.values(received.by_reason).reduce((sum,count)=>sum+count,0)!==received.total
  ||received.reporters>received.total||received.matches>received.total||received.last_30_days>received.total||(received.total>0)!==(received.last_at!==null))incomplete();
 const made=page(value.made,query.made_offset,query.limit,report);
 if(made.items.some(row=>row.reporter.id!==user.id)||made.last_30_days>made.total)incomplete();
 const available=bool(value.linked.available);
 if(available!==viewer.can_view_linked)incomplete();
 const accounts=rows(value.linked.accounts,10,row=>({user:account(row.user),relation:oneOf(row.relation,['deleted','current']),
  deleted_at:nullable(row.deleted_at,date),reports:integer(row.reports),last_at:nullable(row.last_at,date)}));
 const linkedItems=rows(value.linked.items,25,report);
 const total=available?integer(value.linked.total):value.linked.total===null?null:incomplete();
 // At most 10 accounts are listed; below that every linked report belongs to one of them.
 const known=new Set(accounts.map(row=>row.user.id));
 if(!available&&(accounts.length||linkedItems.length)||available&&linkedItems.length!==Math.min(25,total)
  ||accounts.some(row=>row.user.id===user.id||(row.relation==='deleted')!==(row.deleted_at!==null)||(row.reports>0)!==(row.last_at!==null))
  ||accounts.length<10&&linkedItems.some(row=>!known.has(row.reported.id)))incomplete();
 return{...base,user,received,made,linked:{available,accounts,total,items:linkedItems}};
}
