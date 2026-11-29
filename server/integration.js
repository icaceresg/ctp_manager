import { AUTH_CONFIG, HttpError, describeUser } from './auth.js';
import { db } from './db.js';
import { signManagerRequest } from './bridge-signature.js';
import { createAuthorizedReads } from './authorized-reads.js';
import { MANAGER_PUBLIC_ORIGINS, PRE_MANAGER_ORIGIN, PRE_CTP_ORIGIN } from './config.js';
import { COMPETITION_ACTIONS, competitionPayload, correctionPayload, tournamentsByProximity } from './competition-contract.js';
import { GUARD_ACTIONS, guardPayload, guardState, guardId } from './guard-contract.js';
import { RANKED_ACTIONS, rankedPayload, rankedState } from './ranked-contract.js';
import { rankedMonitorState } from './ranked-monitor-contract.js';
import { rankedStatisticsPeriod, rankedStatisticsState } from './ranked-statistics-contract.js';
import { rankedLobbyDetail, rankedLobbyId, rankedChatCursor, rankedChatRequest, rankedLobbyChatReceipt, rankedDecisionRequest, rankedDecisionReceipt, rankedBanRequest, rankedBanReceipt } from './ranked-lobby-contract.js';
import { rankedDisciplineTarget } from './ranked-player-discipline.js';
import { CLUB_ACTIONS, manualClubPayload } from './manual-club-contract.js';
import { ADMIN_ACTIONS, administrationPayload, administrationQuery } from './administration-contract.js';
import { CASE_ACTIONS,casePayload,caseQueryParameters } from './case-contract.js';
import { PRO_VIEW_ACTION, proViewSettings, proViewState } from './pro-view-contract.js';
import { canAccess, canManageStaff, canManageRanked } from '../shared/access.js';
import { staffDirectoryQuery, staffAccessPayload, staffDirectoryResponse, staffAccessResponse } from './staff-access-contract.js';
import { CRM_ERRORS, crmIsRead } from './crm-contract.js';
import { USER_PROFILE_ERRORS, userProfileId, userProfilePayload, userProfileResponse } from './user-profile-contract.js';
import { CLUB_PROFILE_ERRORS, clubProfilePayload, clubProfileResponse } from './club-profile-contract.js';
import { teamRosterPayload, teamRosterProblem, teamRosterQuery, teamRosterRead, teamRosterResponse } from './team-roster-contract.js';
import { tournamentArbitrationRead, tournamentArbitrationResponse, tournamentLiveMatchPayload, tournamentLiveMatchRead, tournamentLiveMatchResponse, tournamentLivePayload, tournamentLiveProblem, tournamentLiveQuery, tournamentLiveRead, tournamentLiveResponse, tournamentRegistrationRosterRead } from './tournament-live-contract.js';
import { tournamentScenarioError, tournamentScenarioPayload, tournamentScenarioResponse } from './tournament-scenario-contract.js';
import {
  DISCIPLINE_ERRORS, USER_DELETE_ERRORS, USER_DELETE_FAILURE_STATUS, USER_DELETE_UNCERTAIN_MESSAGE,
  disciplineOverviewQuery, disciplineUsersQuery, disciplineHistoryQuery,
  disciplineSanctionPayload, disciplineRevokePayload, disciplineReviewPayload, disciplineLiftPayload,
  disciplineAccessQuery, disciplineAccessBanPayload, disciplineAccessUnbanPayload, disciplineAccessResponse, disciplineAccessWriteResponse, ACCESS_ERRORS,
  disciplineOverviewResponse, disciplineUsersResponse, disciplineHistoryResponse, disciplineWriteResponse,
  userDeletePayload, userDeleteResponse,
} from './discipline-contract.js';
import { collectRegisteredPlayers } from './ruleta-contract.js';
import {createPlayerWorkspaceReader} from './player-workspace-client.js';
import {createRankedReportsReader} from './ranked-reports-client.js';
import { createChallengeWorkspaceReader } from './challenge-workspace-contract.js';
import { challengeResolutionRequest, challengeResolutionResponse } from './challenge-resolution-contract.js';
import {PLAYER_WORKSPACE_ERRORS} from './player-workspace-contract.js';
import {RANKED_REPORTS_ERRORS} from './ranked-reports-contract.js';
import {createStaffAlertsClient} from './staff-alerts-client.js';
import {createRankedEventClient} from './ranked-event-client.js';
import {createWebPublicationClient} from './web-publication-client.js';
import { createSanctionResolutionClient } from './sanction-resolution-client.js';
import {createSiteNoticeClient} from './site-notice-client.js';
import { createPlayerLiveReader } from './player-live-client.js';
import { createPublicPlayerLiveRequest } from './player-live-public.js';
import {
  ingestSnapshot, getIntegrationStatus, setIntegrationStatus,
  getCommand, markCommandSending, acknowledgeCommand, failCommand,
  incidentDetail,
  matchDossier,
  getOperatorIdentity,
  rememberCompetitionData,
  rememberGuardState,
  rememberRankedState,
  rememberAdministrationData,
  rememberCaseData,
  rememberProViewState,
  rememberTicketThread,
  auditDirectDecision,
} from './operations.js';
import { TICKET_ERRORS, ticketActionPayload, ticketId, ticketThreadResponse } from './ticket-contract.js';

const ACTION_SECTIONS = Object.freeze({
  [PRO_VIEW_ACTION]: 'realizacion',
  ...Object.fromEntries(CASE_ACTIONS.map(type => [type,'arbitraje'])),
  ...Object.fromEntries(ADMIN_ACTIONS.map(type => [type, '__admin__'])),
  ...Object.fromEntries(COMPETITION_ACTIONS.map((type) => [type, 'operaciones'])),
  ...Object.fromEntries(GUARD_ACTIONS.map(type=>[type,'arbitraje'])),
  ...Object.fromEntries(RANKED_ACTIONS.map(type=>[type,'operaciones'])),
  ...Object.fromEntries(CLUB_ACTIONS.map(type=>[type,'clubes'])),
  'incident.resolve': 'arbitraje',
  'incident.reply': 'arbitraje',
  'stats.review': 'arbitraje',
  'club.verify': 'clubes',
  'discord.retry': 'comunicaciones',
  'sanction.create': 'arbitraje',
  'sanction.revoke': 'arbitraje',
  'sanction.appeal': 'arbitraje',
  'sanction.review': 'arbitraje',
  'stats.correct': 'arbitraje',
  'match.resolve': 'arbitraje', 'match.revert': 'arbitraje',
  'veto.prepare': 'arbitraje', 'veto.reset': 'arbitraje', 'veto.start': 'arbitraje', 'veto.staff_gate': 'arbitraje',
});
const ACTIONS = Object.keys(ACTION_SECTIONS);
const MAX_BYTES = 4 * 1024 * 1024;

export function integrationConfig(env = process.env) {
  const raw = env.CTP_OPERATIONS_URL || '';
  const token = env.CTP_OPERATIONS_TOKEN || '';
  if (!raw && !token) return { configured: false, writes: false, url: null, token: null, pollMs: 0 };
  let url;
  try { url = new URL(raw); } catch { throw new Error('CTP_OPERATIONS_URL no es válida.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.hash || url.search) {
    throw new Error('CTP_OPERATIONS_URL requiere HTTPS y no admite credenciales ni parámetros.');
  }
  if (env.PUBLIC_ORIGIN === PRE_MANAGER_ORIGIN && url.href !== `${PRE_CTP_ORIGIN}/functions/v1/manager-operations`) {
    throw new Error('Manager PRE sólo puede conectarse al servicio de operaciones de CTP PRE.');
  }
  if (token.length < 32 || /\s/.test(token)) throw new Error('CTP_OPERATIONS_TOKEN debe tener al menos 32 caracteres sin espacios.');
  const signingSecret = env.CTP_SIGNING_SECRET || '';
  if (signingSecret.length < 32 || /\s/.test(signingSecret) || signingSecret === token) throw new Error('CTP_SIGNING_SECRET requiere una clave independiente de al menos 32 caracteres sin espacios.');
  const writes = env.CTP_ENABLE_WRITES === 'true';
  if (writes && !MANAGER_PUBLIC_ORIGINS.includes(env.PUBLIC_ORIGIN) && !(loopback && env.CTP_ALLOW_LOCAL_WRITES === 'true')) {
    throw new Error('Las escrituras oficiales requieren PUBLIC_ORIGIN=https://manager.playctp.com o https://pre.manager.playctp.com. Las pruebas locales necesitan un destino loopback y CTP_ALLOW_LOCAL_WRITES=true.');
  }
  const seconds = Number(env.CTP_SYNC_SECONDS || 0);
  if (!Number.isInteger(seconds) || (seconds !== 0 && seconds < 30) || seconds > 86400) throw new Error('CTP_SYNC_SECONDS debe ser 0 o entre 30 y 86400.');
  const snapshotOnDemand = env.CTP_OPERATIONS_SNAPSHOT_ON_DEMAND === 'true';
  return { configured: true, writes, localTestMode: loopback && env.CTP_ALLOW_LOCAL_WRITES === 'true', url: url.href, token, signingSecret, pollMs: seconds * 1000, snapshotOnDemand };
}

export function webOrigin(env = process.env) {
  let url;
  try { url = new URL(env.CTP_WEB_ORIGIN || 'https://playctp.com'); } catch { throw new Error('CTP_WEB_ORIGIN debe ser un origen HTTPS válido o HTTP local.'); }
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !localHttp) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('CTP_WEB_ORIGIN debe ser un origen HTTPS sin ruta, o HTTP de loopback para QA local.');
  return url.origin;
}

function supportedActions(value) {
  if (Array.isArray(value)) return value.filter((a) => ACTIONS.includes(a));
  if (value && typeof value === 'object') return ACTIONS.filter((a) => value[a] === true);
  return [];
}

function integrationError(status, message) { return new HttpError(status, message); }

// Only these semantic provider codes may become user-facing copy. Never relay
// an upstream message, OAuth response or credentials to the browser.
async function ownerServiceFailure(body, response) {
  const drawCommand = body.action === 'command' && COMPETITION_ACTIONS.includes(body.type);
  if ((!drawCommand && (body.action !== 'admin_service' || !['twitch','crm','users','clubs','team_roster','tournament_live','tournament_scenarios','tickets','discipline'].includes(body.service))) || !/^application\/json\b/i.test(response.headers.get('content-type') || '')) return null;
  const reader = response.body?.getReader();
  if (!reader) return null;
  try {
    const chunks = []; let bytes = 0;
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 8192) return null;
      chunks.push(Buffer.from(part.value));
    }
    const error = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (drawCommand) {
      const proof = error?.rejection_receipt;
      const rejected = [409,422].includes(response.status) && error?.ok === false
        && error.code === (response.status === 409 ? 'conflict' : 'invalid_command')
        && proof?.receipt_absent === true && proof.command_id === body.command_id && proof.target_id === body.target_id
        && proof.type === body.type && typeof proof.actor_id === 'string' && proof.actor_id === body.actor_id
        && proof.expected_version === body.expected_version;
      if (rejected) {
        const problem = integrationError(response.status, response.status === 409
          ? 'El estado oficial ha cambiado. Sincroniza y revisa la solicitud.'
          : 'CTP ha rechazado la solicitud. Revisa el recurso y los datos.');
        problem.rejectionReceipt = proof;
        problem.remoteRejected = response.status === 422;
        return problem;
      }
      if (response.status !== 422 || !['tournaments.staff.drawBeforeClose','tournaments.staff.drawVisibilityWindow','tournaments.staff.drawVisibilityLocked',
        'tournaments.staff.directDrawIncomplete','tournaments.staff.directDrawChanged','tournament_live_downstream_started',
        'tournament_live_playoffs_started','tournament_live_redraw_required'].includes(error?.draw_error)) return null;
      const problem = integrationError(422, error.draw_error);
      problem.remoteRejected = true;
      return problem;
    }
    if (body.service === 'crm') {
      const message = typeof error?.crm_error === 'string' && Object.hasOwn(CRM_ERRORS, error.crm_error) ? CRM_ERRORS[error.crm_error] : null;
      return message ? integrationError(response.status === 409 ? 409 : 422, message) : null;
    }
    if (body.service === 'tickets') {
      const message = typeof error?.ticket_error === 'string' && Object.hasOwn(TICKET_ERRORS, error.ticket_error) ? TICKET_ERRORS[error.ticket_error] : null;
      return message ? integrationError(422, message) : null;
    }
    if (body.service === 'discipline') {
      const messages = String(body.payload?.action).startsWith('access_') ? { ...DISCIPLINE_ERRORS, ...ACCESS_ERRORS } : DISCIPLINE_ERRORS;
      const message = typeof error?.discipline_error === 'string' && Object.hasOwn(messages, error.discipline_error) ? messages[error.discipline_error] : null;
      return message ? integrationError(response.status === 409 ? 409 : 422, message) : null;
    }
    if (body.service === 'tournament_live') {
      const message = tournamentLiveProblem(error?.live_error);
      return message ? integrationError(error.live_error === 'tournament_live_conflict' ? 409 : 422, message) : null;
    }
    if (body.service === 'tournament_scenarios') return tournamentScenarioError(error?.scenario_error, response.status);
    if (body.service === 'team_roster') {
      const message = teamRosterProblem(error?.roster_error);
      return message ? integrationError(error.roster_error === 'team_roster_conflict' ? 409 : 422, message) : null;
    }
    if (body.service === 'clubs') {
      const message = typeof error?.profile_error === 'string' && Object.hasOwn(CLUB_PROFILE_ERRORS, error.profile_error) ? CLUB_PROFILE_ERRORS[error.profile_error] : null;
      return message ? integrationError(response.status === 409 || error.profile_error === 'club_profile_conflict' ? 409 : 422, message) : null;
    }
    if (body.service === 'users' && typeof error?.delete_error === 'string') {
      if (!Object.hasOwn(USER_DELETE_ERRORS, error.delete_error)) return null;
      const expectedStatus = USER_DELETE_FAILURE_STATUS[error.delete_error];
      if (expectedStatus && response.status !== expectedStatus) return null;
      return integrationError(expectedStatus || (error.delete_error === 'user_delete_conflict' ? 409 : 422), USER_DELETE_ERRORS[error.delete_error]);
    }
    if (body.service === 'users') {
      const message = typeof error?.profile_error === 'string' && Object.hasOwn(USER_PROFILE_ERRORS, error.profile_error) ? USER_PROFILE_ERRORS[error.profile_error] : null;
      return message ? integrationError(response.status === 409 ? 409 : 422, message) : null;
    }
    if (error?.code !== 'provider_error') return null;
    const messages = {
      configPending: 'La conexión de Twitch está pendiente de configurar en el servidor.',
      stateExpired: 'La autorización ha caducado o ya se ha usado. Vuelve a conectar Twitch.',
      wrongChannel: 'Autoriza con la cuenta de Twitch de playctp. La cuenta seleccionada no pertenece al canal.',
      authorizationRejected: 'Twitch no ha confirmado la autorización. Vuelve a conectar el canal.',
      tooManyAttempts: 'Se han realizado demasiados intentos. Espera antes de volver a conectar Twitch.',
      invalidCallback: 'La respuesta de Twitch no es válida. Vuelve a iniciar la conexión.',
    };
    const key = typeof error.provider_error === 'string' && error.provider_error.startsWith('integrations.twitch.') ? error.provider_error.slice('integrations.twitch.'.length) : '';
    return messages[key] ? integrationError(response.status === 409 ? 409 : response.status === 429 ? 429 : response.status >= 500 ? 502 : 400, messages[key]) : null;
  } catch { return null; }
  finally { await reader.cancel().catch(() => {}); }
}

/** Bounded JSON transport. Remote bodies and URLs are never used as error messages. */
export function createOperationsTransport(config, fetchImpl = fetch) {
  return async function request(body) {
    if (!config.configured) throw integrationError(503, 'Conexión con CTP sin configurar.');
    const deletingAccount = body?.action === 'admin_service' && body.service === 'users' && body.payload?.action === 'delete';
    let response;
    try {
      const serialized = JSON.stringify(body);
      response = await fetchImpl(config.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(body.action === 'admin_service' ? 25_000 : 10_000),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}`, ...signManagerRequest(serialized, config.signingSecret) },
        body: serialized,
      });
      if (!response.ok) {
        const readerErrors = body.action === 'player_workspace' ? PLAYER_WORKSPACE_ERRORS : body.action === 'ranked_reports' ? RANKED_REPORTS_ERRORS : null;
        if (readerErrors && [400, 404].includes(response.status)
          && /^application\/json\b/i.test(response.headers.get('content-type') || '')) {
          // Only exact reader codes with their matching status retain query
          // semantics. Unknown bodies keep the existing generic fallback.
          const reader = response.body?.getReader();
          let code = null;
          if (reader) {
            try {
              const chunks = []; let bytes = 0;
              for (;;) {
                const part = await reader.read(); if (part.done) break;
                bytes += part.value.byteLength;
                if (bytes > 8192) throw new Error('bounded_query_error');
                chunks.push(Buffer.from(part.value));
              }
              const failure = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              const expected = `${body.action}_${response.status === 404 ? 'not_found' : 'invalid'}`;
              if (failure?.ok === false && failure.code === expected) code = expected;
            } catch { /* SQL messages and malformed bodies are never relayed. */ }
            finally { await reader.cancel().catch(() => {}); }
          }
          if (code) {
            const error = integrationError(response.status, readerErrors[code]);
            error.remoteRejected = true;
            throw error;
          }
        }
        const ownerFailure = await ownerServiceFailure(body, response);
        if (ownerFailure) throw ownerFailure;
        await response.body?.cancel().catch(() => {});
        if ([401, 403].includes(response.status)) {
          // An explicit authentication/authorization denial cannot apply the
          // command. A first-attempt denial can therefore be discarded safely;
          // an earlier ambiguous attempt must still retain its command ID.
          const error = integrationError(body.action === 'command' ? 502 : 403, 'CTP ha rechazado las credenciales o los permisos del operador.');
          error.remoteRejected = true;
          throw error;
        }
        if (response.status === 409) throw integrationError(409, 'El estado oficial ha cambiado. Sincroniza y revisa la solicitud.');
        if ([400, 404, 422].includes(response.status)) {
          const error = integrationError(422, 'CTP ha rechazado la solicitud. Revisa el recurso y los datos.');
          error.remoteRejected = [400, 422].includes(response.status);
          throw error;
        }
        throw integrationError(502, 'CTP no está disponible. Puedes volver a intentarlo.');
      }
      if (!/^application\/json\b/i.test(response.headers.get('content-type') || '')) {
        await response.body?.cancel();
        throw integrationError(502, 'CTP ha devuelto una respuesta no válida.');
      }
      const declared = Number(response.headers.get('content-length') || 0);
      if (declared > MAX_BYTES) {
        await response.body?.cancel();
        throw integrationError(502, 'La respuesta de CTP supera el límite permitido.');
      }
      const reader = response.body?.getReader();
      if (!reader) throw integrationError(502, 'CTP ha devuelto una respuesta vacía.');
      const chunks = []; let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) {
          await reader.cancel();
          throw integrationError(502, 'La respuesta de CTP supera el límite permitido.');
        }
        chunks.push(Buffer.from(value));
      }
      let parsed;
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw integrationError(502, 'CTP ha devuelto JSON no válido.'); }
      // Candidate lookup is the only bridge action whose RPC returns a JSON
      // array. Keep the object contract for snapshots, queries and commands.
      const validData = body.action === 'club_candidates'
        ? Array.isArray(parsed?.data)
        : parsed?.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data);
      if (!parsed || parsed.ok !== true || !validData) {
        throw integrationError(502, 'CTP no ha confirmado la solicitud.');
      }
      return parsed.data;
    } catch (error) {
      if (error instanceof HttpError) {
        // A lost or malformed acknowledgement does not prove that the database
        // rolled back. Keep definitive permission/validation denials unchanged.
        if (deletingAccount && error.status === 502 && !error.remoteRejected) throw integrationError(502, USER_DELETE_UNCERTAIN_MESSAGE);
        throw error;
      }
      if (deletingAccount) throw integrationError(502, USER_DELETE_UNCERTAIN_MESSAGE);
      throw integrationError(502, 'No se ha podido contactar con CTP. Reintenta cuando vuelva la conexión.');
    }
  };
}

export function officialPayload(type, payload = {}) {
  if (type === PRO_VIEW_ACTION) return proViewSettings(payload);
  if (CASE_ACTIONS.includes(type)) return casePayload(type,payload);
  if (ADMIN_ACTIONS.includes(type)) return administrationPayload(type, payload);
  if (GUARD_ACTIONS.includes(type)) return guardPayload(type,payload);
  if (RANKED_ACTIONS.includes(type)) return rankedPayload(type,payload);
  if (CLUB_ACTIONS.includes(type)) return manualClubPayload(type,payload);
  if (COMPETITION_ACTIONS.includes(type)) return competitionPayload(type, payload);
  if (type === 'stats.correct') return correctionPayload(payload);
  if (type.startsWith('sanction.')) {
    const reason = String(payload.reason || '').trim();
    if (reason.length < 12 || reason.length > 2000) throw integrationError(422, 'La decisión disciplinaria necesita entre 12 y 2000 caracteres.');
    if (type === 'sanction.create') return Object.fromEntries(['incident_id', 'subject_type', 'subject_id', 'restriction', 'scopes', 'starts_at', 'ends_at'].map((key) => [key, payload[key]]).concat([['reason', reason]]));
    if (type === 'sanction.review') return { reason, decision: payload.decision };
    if (['sanction.appeal', 'sanction.revoke'].includes(type)) return { reason };
    throw integrationError(422, 'Acción disciplinaria no admitida.');
  }
  if (type === 'incident.reply') {
    const text = String(payload.text || '').trim();
    if (!text || text.length > 2000) throw integrationError(422, 'La respuesta necesita entre 1 y 2000 caracteres.');
    return { text };
  }
  if (type === 'stats.review') return { approve: payload.decision === 'approve', note: payload.reason || '' };
  if (type === 'club.verify') {
    const note = String(payload.reason || '').trim();
    if (note.length < 12 || note.length > 500) throw integrationError(422, 'La revisión del club necesita un motivo de entre 12 y 500 caracteres.');
    return { approve: payload.decision === 'verify', note };
  }
  if (type === 'incident.resolve') {
    const reason = String(payload.resolution || payload.reason || '').trim();
    if (reason.length < 8 || reason.length > 2000) throw integrationError(422, 'La resolución necesita un motivo de entre 8 y 2000 caracteres.');
    const result = { reason };
    for (const key of ['maps_a', 'maps_b', 'winner_team_id', 'winner_side']) {
      if (payload[key] !== undefined) result[key] = payload[key];
    }
    if (payload.decision === 'cancel') result.decision = 'cancel';
    return result;
  }
  if (type === 'discord.retry') return {};
  throw integrationError(422, 'Acción oficial no admitida.');
}

let activeSync = null;
let activeIncidentSync = null;
let lastSnapshotAttemptAt = 0;
const sending = new Set();
const config = integrationConfig();
const request = createOperationsTransport(config);
const requestPlayerLive = createPublicPlayerLiveRequest({ config: AUTH_CONFIG });
export const getPlayerLiveDirectory = createPlayerLiveReader({ request: requestPlayerLive, actorFor: user => String(user.id), configured: () => AUTH_CONFIG.mode === 'ctp' });
const staffAlertsService=createStaffAlertsClient({request,actorFor:user=>getOperatorIdentity(user.id),writesEnabled:()=>config.writes});
export const rankedEventService=createRankedEventClient({request,actorFor:user=>getOperatorIdentity(user.id),writesEnabled:()=>config.writes});
export const webPublicationService=createWebPublicationClient({request,actorFor:user=>getOperatorIdentity(user.id),writesEnabled:()=>config.writes});
export const siteNoticeService=createSiteNoticeClient({request,actorFor:user=>getOperatorIdentity(user.id),writesEnabled:()=>config.writes});
export const sanctionResolutionService = createSanctionResolutionClient({
  request, actorFor: user => getOperatorIdentity(user.id), writesEnabled: () => config.writes,
});
setIntegrationStatus({ configured: config.configured, write_enabled: config.configured && config.writes, local_test_mode: config.localTestMode === true, web_origin: webOrigin(), snapshot_on_demand: config.snapshotOnDemand === true });

export function integrationStatus() {
  const stored = getIntegrationStatus();
  return {
    configured: config.configured,
    local_test_mode: config.localTestMode === true,
    write_enabled: config.configured && config.writes,
    syncing: Boolean(activeSync || activeIncidentSync),
    last_sync_at: stored.last_sync_at || null,
    last_incident_sync_at: stored.last_incident_sync_at || null,
    last_error: stored.last_error || null,
    supported_actions: supportedActions(stored.supported_actions),
    web_origin: webOrigin(),
    possibly_truncated: stored.possibly_truncated === true,
    competition_cutover_enabled: typeof stored.competition_cutover_enabled === 'boolean' ? stored.competition_cutover_enabled : null,
    poll_seconds: config.pollMs / 1000,
    snapshot_on_demand: config.snapshotOnDemand === true,
  };
}

function syncIncidents() {
  if (activeIncidentSync) return activeIncidentSync;
  const observedBefore = Date.now();
  activeIncidentSync = request({ action: 'incidents_snapshot' }).then(snapshot => {
    const complete = snapshot?.collection_complete?.incidents;
    if (!Array.isArray(snapshot?.incidents) || !Number.isFinite(Date.parse(snapshot.generated_at))
      || typeof complete !== 'boolean') return false;
    ingestSnapshot({ generated_at: snapshot.generated_at, incidents: snapshot.incidents,
      collection_complete: { incidents: complete } }, { observedBefore });
    setIntegrationStatus({ last_incident_sync_at: new Date().toISOString() });
    return true;
  }).catch(() => false).finally(() => { activeIncidentSync = null; });
  return activeIncidentSync;
}

function startOperationsSnapshot(incidents) {
  const observedBefore = Date.now();
  lastSnapshotAttemptAt = observedBefore;
  activeSync = (async () => {
    try {
      const snapshot = await request({ action: 'snapshot' });
      if (['matches', 'incidents', 'stats', 'clubs', 'deliveries'].some((key) => !Array.isArray(snapshot[key]))) {
        throw integrationError(502, 'CTP ha devuelto una instantánea incompleta. Se conservan los últimos datos válidos.');
      }
      const actions = supportedActions(snapshot.supported_actions);
      const independent = await incidents;
      if (independent) delete snapshot.incidents;
      ingestSnapshot(snapshot, { observedBefore });
      const syncedAt = new Date().toISOString();
      setIntegrationStatus({ last_sync_at: syncedAt, last_incident_sync_at: independent ? undefined : syncedAt, last_error: null, supported_actions: actions, possibly_truncated: snapshot.possibly_truncated === true, competition_cutover_enabled: typeof snapshot.competition_cutover_enabled === 'boolean' ? snapshot.competition_cutover_enabled : null });
    } catch (error) {
      const safe = error instanceof HttpError && error.status >= 500 ? error.message : 'No se ha podido sincronizar CTP. Se conservan los últimos datos válidos.';
      setIntegrationStatus({ last_error: safe });
      throw integrationError(error instanceof HttpError ? error.status : 502, safe);
    } finally {
      await incidents;
    }
  })().finally(() => { activeSync = null; });
  return activeSync;
}

export async function syncOperations() {
  if (activeSync) throw integrationError(409, 'Ya hay una sincronización en curso.');
  await startOperationsSnapshot(syncIncidents());
  return integrationStatus();
}

export async function refreshOperationsOnDemand() {
  if (!config.snapshotOnDemand) return;
  if (!activeSync) {
    const lastSuccess = Date.parse(getIntegrationStatus().last_sync_at) || 0;
    const lastAttempt = Math.max(lastSuccess, lastSnapshotAttemptAt);
    if (lastAttempt && Date.now() - lastAttempt < (config.pollMs || 60_000)) return;
  }
  await (activeSync ?? startOperationsSnapshot(syncIncidents())).catch(() => {});
}

export async function sendOperationCommand(id) {
  if (!config.configured) throw integrationError(503, 'Conexión con CTP sin configurar.');
  if (!config.writes) throw integrationError(403, 'Los envíos a CTP están desactivados. Se requiere habilitación explícita en el servidor.');
  const command = getCommand(id);
  if (!command) throw integrationError(404, 'Solicitud no encontrada.');
  const recoverable = command.status === 'sending' && Date.now() - command.updated_at >= 30_000;
  if (!['pending', 'failed'].includes(command.status) && !recoverable) throw integrationError(409, 'Esta solicitud ya está confirmada o no admite envío.');
  const rawType = command.type || command.action;
  const type = rawType === 'incident.note' ? 'incident.reply' : rawType;
  if (!command.attempts && (command.source_available === false || (Number.isInteger(command.source_version_current) && command.expected_version !== command.source_version_current))) {
    throw integrationError(409, 'El recurso oficial ha cambiado o ya no está disponible. Sincroniza y revisa la solicitud.');
  }
  if (!ACTIONS.includes(type) || !integrationStatus().supported_actions.includes(type)) throw integrationError(422, 'CTP no admite todavía esta acción. La solicitud permanece pendiente.');
  const author = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(command.actor_id);
  if (!author) throw integrationError(403, 'El autor de esta solicitud ya no tiene acceso.');
  const user = describeUser(author);
  if (!user.is_admin && !user.sections.includes(ACTION_SECTIONS[type])) throw integrationError(403, 'El autor de esta solicitud ya no tiene el permiso necesario.');
  if (sending.has(command.id)) throw integrationError(409, 'Esta solicitud ya se está enviando.');
  const payload = officialPayload(type, command.payload);
  sending.add(command.id);
  try {
    markCommandSending(command.id);
    const commandId = command.idempotency_key || command.id;
    const targetId = command.target_id || command.resource_id;
    const result = await request(type === PRO_VIEW_ACTION ? {
      action: 'pro_view_configure', actor_id: getOperatorIdentity(command.actor_id), commandId,
      expectedRevision: command.expected_version, settings: payload,
    } : {
      action: 'command', actor_id: getOperatorIdentity(command.actor_id), command_id: commandId,
      type, target_id: targetId,
      expected_version: command.expected_version ?? command.payload?.expected_version,
      payload,
    });
    if (type === PRO_VIEW_ACTION ? result.applied !== true || result.commandId !== commandId || !Number.isSafeInteger(result.revision) || result.revision < 1 : result.applied !== true || result.command_id !== commandId || result.type !== type || result.target_id !== targetId) throw integrationError(502, 'CTP no ha confirmado la aplicación de esta solicitud.');
    acknowledgeCommand(command.id, { confirmed: true, external_id: result.external_id || result.command_id || result.commandId, source_version: type === PRO_VIEW_ACTION ? result.revision : result.source_version ?? result.version, revision_id: result.revision_id });
    let sync_pending = false;
    if (['stats.correct','incident.status','match.resolve','match.revert'].includes(type)) {
      try {
        // A demand refresh can have started before CTP applied the command.
        if (config.snapshotOnDemand && activeSync) await activeSync.catch(() => {});
        if (config.snapshotOnDemand && activeSync) await activeSync;
        else await syncOperations();
      } catch { sync_pending = true; }
    }
    return { ok: true, confirmed: true, command_id: command.id, sync_pending };
  } catch (error) {
    const safe = error instanceof HttpError ? error.message : 'No se ha confirmado el envío a CTP.';
    failCommand(command.id, { message: safe, rejection_receipt: error.rejectionReceipt,
      definitive_rejection: !command.attempts && (error.remoteRejected === true || ((GUARD_ACTIONS.includes(type) || type === PRO_VIEW_ACTION) && error.status === 409)) });
    throw integrationError(error instanceof HttpError ? error.status : 502, safe);
  } finally { sending.delete(command.id); }
}

export async function getProViewState(user) {
  if (!user?.is_admin && !user?.sections?.includes('realizacion')) throw integrationError(403, 'Necesitas acceso de producción para gestionar Pro View.');
  if (!integrationStatus().supported_actions.includes(PRO_VIEW_ACTION)) throw integrationError(503, 'El puente CTP todavía no tiene habilitado Pro View.');
  const state = proViewState(await request({ action: 'pro_view_state', actor_id: getOperatorIdentity(user.id) }));
  return rememberProViewState(state);
}

export async function getGuardState(user,id,{includeEvents=true}={}) {
  if(!user?.is_admin&&!user?.sections?.includes('arbitraje'))throw integrationError(403,'Necesitas acceso de arbitraje.');
  guardId(id);
  if(!integrationStatus().supported_actions.includes('guard.start'))throw integrationError(503,'El puente CTP todavía no tiene habilitada la integración Guard.');
  const state=guardState(await request({action:'guard_state',actor_id:getOperatorIdentity(user.id),target_id:id,...(includeEvents?{}:{include_events:false})}),id);
  return rememberGuardState(state,{compact:!includeEvents});
}
export async function getRankedState(user) {
  if (!user?.is_admin) throw integrationError(403, 'La programación de Ranked requiere administración.');
  if (!integrationStatus().supported_actions.includes('ranked.season.schedule')) throw integrationError(503, 'El puente CTP todavía no tiene habilitadas las seasons de Ranked.');
  return rememberRankedState(rankedState(await request({ action: 'ranked_state', actor_id: getOperatorIdentity(user.id) })));
}
export async function getRankedMonitor(user) {
  requireRankedOperator(user);
  return rankedMonitorState(await request({action: 'ranked_monitor', actor_id: getOperatorIdentity(user.id)}));
}
export async function getRankedStatistics(user, value) {
  requireRankedOperator(user);
  const period = rankedStatisticsPeriod(value);
  try {
    return rankedStatisticsState(await request({action: 'ranked_statistics', actor_id: getOperatorIdentity(user.id), period}), period);
  } catch (error) {
    // Manager only sends known periods, so a CTP rejection means an older CTP
    // build without this reader or, for the season view, no active season.
    if (error.status === 422 && error.remoteRejected) {
      throw integrationError(period === 'season' ? 409 : 503, period === 'season'
        ? 'No hay ninguna temporada de Ranked activa en CTP.'
        : 'Esta versión de CTP todavía no ofrece las estadísticas de Ranked.');
    }
    throw error;
  }
}
function requireRankedOperator(user){
 if(!user?.id)throw integrationError(401,'Necesitas iniciar sesión.');
 if(!canManageRanked(user)||(user.auth_mode!=='ctp'&&config.configured&&!config.localTestMode))throw integrationError(403,'La supervisión de Ranked requiere ser administrador o árbitro de CTP.');
}
export async function getRankedLobbyDetail(user,lobbyId,before=null) {
  requireRankedOperator(user);
  lobbyId=rankedLobbyId(lobbyId);before=rankedChatCursor(before);
  const value=rankedLobbyDetail(await request({action:'ranked_lobby_detail',actor_id:getOperatorIdentity(user.id),target_id:lobbyId,before}),lobbyId);
  if(!value)throw integrationError(404,'No se ha encontrado esta partida Ranked.');
  // CTP grants Ranked moderation to every enabled admin/referee staff binding.
 const {can_moderate,...detail}=value,moderate=can_moderate&&config.writes;
 return {...detail,chat:{...detail.chat,can_send:detail.chat.can_send&&config.writes},can_decide:canDecideRanked(user)||moderate,can_ban:moderate};
}
/** On-demand disciplinary read for the exact player selected in this lobby. */
export async function getRankedPlayerDiscipline(user,lobbyId,rawSlot,query={}) {
 requireRankedOperator(user);
 if(!user.is_admin&&!user.sections?.includes('arbitraje'))throw integrationError(403,'Necesitas acceso de arbitraje.');
 lobbyId=rankedLobbyId(lobbyId);
 if(typeof rawSlot!=='string'||!(/^[1-8]$/).test(rawSlot)||Object.keys(query).some(key=>key!=='username')
   ||typeof query.username!=='string'||!query.username||Array.from(query.username).length>100
   ||/[\u0000-\u001f\u007f]/.test(query.username))throw integrationError(400,'Selecciona un jugador de la partida.');
 const slot=Number(rawSlot),username=query.username;
 const [detail,historyPage]=await Promise.all([
  getRankedLobbyDetail(user,lobbyId),getOperationHistory(user,{kind:'match',query:lobbyId,limit:100}),
 ]);
 const target=rankedDisciplineTarget(detail,historyPage,lobbyId,slot,username);
 const history=await getDisciplineHistory(user,target);
 if(history.user.username!==username)throw integrationError(409,'La identidad del jugador ha cambiado. Actualiza la partida antes de consultar el historial.');
 return{...history,context:{lobby_id:lobbyId,slot,username}};
}
export async function sendRankedLobbyChat(user,lobbyId,body){
 requireRankedOperator(user);lobbyId=rankedLobbyId(lobbyId);const input=rankedChatRequest(body);
 if(!config.writes)throw integrationError(403,'Los envíos a CTP están desactivados.');
 return rankedLobbyChatReceipt(await request({action:'ranked_lobby_chat',actor_id:getOperatorIdentity(user.id),target_id:lobbyId,...input}),lobbyId,input);
}
/** CTP administrators may use the console command; referees use CTP's staff moderation receipt. */
const canDecideRanked=user=>Boolean(user?.is_admin&&(user.auth_mode!=='ctp'||user.ctp_role==='admin')&&config.writes
 &&['admin.ranked.lobby.resolve','admin.ranked.lobby.cancel'].every(type=>integrationStatus().supported_actions.includes(type)));
// The CTP command hash includes the version read before the first attempt; a retry must reuse it.
const rankedDecisions=new Map();
export async function decideRankedLobby(user,lobbyId,body){
 requireRankedOperator(user);lobbyId=rankedLobbyId(lobbyId);const input=rankedDecisionRequest(body);
 if(!canDecideRanked(user)){
  if(!config.writes)throw integrationError(403,'Los envíos a CTP están desactivados.');
  // CTP re-checks the admin/referee role, the lobby state and replays this request ID.
  const receipt=await moderationRequest({action:'ranked_lobby_decision',actor_id:getOperatorIdentity(user.id),target_id:lobbyId,request_id:input.request_id,decision:input.decision,side:input.side,reason:input.reason},
   'CTP no ha aceptado la decisión. Comprueba que la partida sigue abierta y que la victoria solo se da con equipos y mapa asignados.');
  return rankedDecisionReceipt(receipt,lobbyId,input);
 }
 const type=input.decision==='winner'?'admin.ranked.lobby.resolve':'admin.ranked.lobby.cancel';
 const payload=input.decision==='winner'?{side:input.side,reason:input.reason}:{reason:input.reason};
 const actor=getOperatorIdentity(user.id),key=`${actor}:${input.request_id}`;
 let pending=rankedDecisions.get(key);
 if(pending&&(pending.lobbyId!==lobbyId||pending.type!==type||JSON.stringify(pending.payload)!==JSON.stringify(payload)))throw integrationError(409,'Esta referencia ya se usó para otra decisión. Actualiza la partida.');
 if(!pending){
  const page=await request({action:'admin_query',actor_id:actor,resource:'ranked_lobbies',target_id:lobbyId,filters:{page:0,limit:1}});
  const row=Array.isArray(page?.items)?page.items.find(item=>item?.id===lobbyId):null;
  if(!row)throw integrationError(404,'No se ha encontrado esta partida Ranked.');
  if(['closed','cancelled'].includes(row.status))throw integrationError(409,'La partida ya está cerrada.');
  if(type==='admin.ranked.lobby.resolve'&&!['ready','reported','disputed'].includes(row.status))throw integrationError(409,'Solo se puede dar la victoria cuando los equipos y el mapa están asignados.');
  if(!Number.isSafeInteger(row.manager_version))throw integrationError(502,'CTP no ha devuelto la versión de la partida.');
  pending={lobbyId,type,payload,version:row.manager_version};
  if(rankedDecisions.size>500)rankedDecisions.delete(rankedDecisions.keys().next().value);
  rankedDecisions.set(key,pending);
 }
 const result=await request({action:'command',actor_id:actor,command_id:input.request_id,type,target_id:lobbyId,expected_version:pending.version,payload});
 if(result?.applied!==true||result.command_id!==input.request_id||result.type!==type||result.target_id!==lobbyId)throw integrationError(502,'CTP no ha confirmado la decisión. Reintenta para comprobarla sin duplicarla.');
 rankedDecisions.delete(key);
 return{applied:true,lobby_id:lobbyId,request_id:input.request_id,decision:input.decision,side:input.side};
}
/** Block one player of the match from Ranked for N minutes. Admins and referees; never staff accounts. */
export async function banRankedPlayer(user,lobbyId,body){
 requireRankedOperator(user);lobbyId=rankedLobbyId(lobbyId);const input=rankedBanRequest(body);
 if(!config.writes)throw integrationError(403,'Los envíos a CTP están desactivados.');
 const receipt=await moderationRequest({action:'ranked_player_ban',actor_id:getOperatorIdentity(user.id),target_id:lobbyId,request_id:input.request_id,slot:input.slot,username:input.username,minutes:input.minutes,reason:input.reason},
  'CTP no ha aceptado el bloqueo. No se puede bloquear a administradores ni árbitros, y la duración va de 1 minuto a 7 días.');
 return rankedBanReceipt(receipt,lobbyId,input);
}
async function moderationRequest(body,rejected){
 try{return await request(body);}
 catch(error){
  if(!(error instanceof HttpError))throw error;
  if(error.status===409)throw integrationError(409,'La partida o sus jugadores han cambiado. Actualiza la partida y repite la acción.');
  if(error.status===422)throw integrationError(422,rejected);
  if(error.status===403)throw integrationError(403,'CTP no permite esta acción a tu cuenta. Se necesita ser administrador o árbitro de CTP.');
  throw error;
 }
}
export async function getClubCandidates(user, query) {
  if (!user?.is_admin) throw integrationError(403, 'La creación manual de clubes requiere administración.');
  if (typeof query !== 'string' || query.trim().length < 3 || query.length > 40) throw integrationError(400, 'Busca un jugador con 3–40 caracteres.');
  if (!integrationStatus().supported_actions.includes('club.create')) throw integrationError(503, 'El puente CTP todavía no admite altas manuales de clubes.');
  const result = await request({ action: 'club_candidates', actor_id: getOperatorIdentity(user.id), query: query.trim() });
  if (!Array.isArray(result) || result.length > 20 || result.some(row => !row || !/^[0-9a-f-]{36}$/i.test(row.id) || typeof row.username !== 'string')) throw integrationError(502, 'CTP ha devuelto candidatos no válidos.');
  return result.map(row => ({ id: row.id, username: row.username.slice(0, 100) }));
}
export async function getIncidentContext(user, id, cursor) {
  // This local permission/resource check runs before any network request.
  const { incident } = await getOfficialIncident(user, id);
  if (incident.source !== 'ctp') throw integrationError(422, 'Este expediente es interno y no tiene conversación en CTP.');
  if (cursor !== undefined && cursor !== null && (typeof cursor !== 'string' || cursor.length > 160)) throw integrationError(400, 'Cursor no válido.');
  const result = await request({ action: 'case_context', actor_id: getOperatorIdentity(user.id), target_id: id, cursor: cursor || null });
  if (result.incident_id !== id || !Array.isArray(result.messages) || result.messages.length > 50 ||
    (result.next_cursor !== null && (typeof result.next_cursor !== 'string' || result.next_cursor.length > 160))) {
    throw integrationError(502, 'CTP ha devuelto un contexto no válido.');
  }
  const messages = result.messages.map((message) => {
    if (!message || typeof message.id !== 'string' || typeof message.text !== 'string' || !['ticket', 'ranked'].includes(message.source) || typeof message.created_at !== 'string') {
      throw integrationError(502, 'CTP ha devuelto un mensaje no válido.');
    }
    return { id: message.id.slice(0, 160), author_name: String(message.author_name || '').slice(0, 160), text: message.text.slice(0, 16000),
      created_at: message.created_at, source: message.source, is_staff: message.is_staff === true };
  });
  return { incident_id: id, messages, next_cursor: result.next_cursor,
    web_path: typeof result.web_path === 'string' && /^\/(?!\/)/.test(result.web_path) && !result.web_path.includes('\\') ? result.web_path : null };
}

// CTP pages tournaments by start date, latest first. Manager reads every page
// (up to 2,000 tournaments; any older ones are the farthest in the past) so the
// list can start with the nearest dates, then pages it with its own offset cursor.
const TOURNAMENT_READ_PAGES = 20;
async function tournamentsNearestFirst(user, { cursor, limit, ...filters }) {
  if (cursor !== undefined && !/^\d{1,5}$/.test(cursor)) throw integrationError(400, 'Cursor no válido. Vuelve a cargar la lista.');
  const offset = Number(cursor || 0);
  const items = [];
  let games = null, next = null;
  for (let page = 0; page < TOURNAMENT_READ_PAGES; page++) {
    const result = await request({ action: 'competition', actor_id: getOperatorIdentity(user.id), resource: 'tournaments', target_id: null, filters: { ...filters, limit: 100, ...(next ? { cursor: next } : {}) } });
    if (!Array.isArray(result?.items) || result.items.length > 100 || (result.next_cursor != null && (typeof result.next_cursor !== 'string' || result.next_cursor.length > 512))) throw integrationError(502, 'CTP ha devuelto una página no válida.');
    items.push(...result.items);
    games ??= result.games;
    next = result.next_cursor;
    if (!next) break;
  }
  const sorted = tournamentsByProximity(items);
  return { items: sorted.slice(offset, offset + limit), next_cursor: offset + limit < sorted.length ? String(offset + limit) : null, games };
}

/** Read official competition data using the caller's bound staff identity. */
export async function getCompetitionData(user, query = {}) {
  const resource = query.resource || 'tournaments';
  if (!['tournaments', 'tournament', 'history', 'statistics', 'match', 'referee_queue'].includes(resource)) throw integrationError(400, 'Consulta de competición no válida.');
  // Referees also read tournaments; CTP only lets them manage what their scopes allow.
  const allowed = ['statistics', 'match', 'referee_queue'].includes(resource) ? ['arbitraje'] : ['operaciones', 'arbitraje'];
  if (!user?.is_admin && !allowed.some((section) => user?.sections?.includes(section))) throw integrationError(403, 'No tienes permiso para esta consulta.');
  const filters = {};
  for (const key of ['query', 'status', 'kind', 'tournament_id', 'date_from', 'date_to', 'cursor']) {
    if (query[key] !== undefined && query[key] !== '') {
      if (typeof query[key] !== 'string' || query[key].length > (key === 'cursor' ? 512 : 160)) throw integrationError(400, 'Filtro de consulta no válido.');
      filters[key] = query[key];
    }
  }
  for (const key of ['date_from', 'date_to']) if (filters[key] && (!/^\d{4}-\d{2}-\d{2}$/.test(filters[key]) || !Number.isFinite(Date.parse(filters[key])))) throw integrationError(400, 'Fecha de filtro no válida.');
  if (filters.date_from && filters.date_to && filters.date_from > filters.date_to) throw integrationError(400, 'El intervalo de fechas está invertido.');
  const limit = Number(query.limit || 25);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw integrationError(400, 'Tamaño de página no válido.');
  filters.limit = limit;
  const target_id = query.target_id || null;
  if (target_id !== null && (typeof target_id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,159}$/i.test(target_id))) throw integrationError(400, 'Identificador no válido.');
  if (['tournament', 'statistics', 'match'].includes(resource) && !target_id) throw integrationError(400, 'Selecciona un recurso.');
  const result = resource === 'tournaments' ? await tournamentsNearestFirst(user, filters)
    : await request({ action: 'competition', actor_id: getOperatorIdentity(user.id), resource, target_id, filters });
  const list = (value, max) => Array.isArray(value) && value.length <= max && value.every((row) => row && typeof row === 'object' && !Array.isArray(row));
  if (resource === 'tournament') {
    if (!result.tournament || result.tournament.id !== target_id || !list(result.participants, 256) || !list(result.matches, 2000) || !list(result.games, 1000)) throw integrationError(502, 'CTP ha devuelto un torneo incompleto.');
  } else if (resource === 'match') {
    if (result.match?.id !== target_id || !Number.isInteger(result.match?.manager_version) || !['steps', 'pool', 'messages', 'reports'].every(key => list(result[key], 1000))) throw integrationError(502, 'CTP ha devuelto un partido incompleto.');
    if(result.dossier&&(result.dossier.id!==target_id||result.dossier.version!==result.match.manager_version||!list(result.dossier.roster,100)||!list(result.dossier.statistics,100)||!list(result.dossier.maps,30)))throw integrationError(502,'CTP ha devuelto un dossier incoherente.');
  } else if (!list(result.items, resource === 'statistics' ? 100 : limit) || (result.next_cursor != null && (typeof result.next_cursor !== 'string' || result.next_cursor.length > 512))) {
    throw integrationError(502, 'CTP ha devuelto una página no válida.');
  }
  if (resource === 'tournaments' && !list(result.games, 1000)) throw integrationError(502, 'CTP no ha devuelto los juegos disponibles.');
  return rememberCompetitionData(resource, result);
}

export const getOperationHistory = (user, query = {}) => getCompetitionData(user, { ...query, resource: 'history' });

/** Historic dossiers are read on demand by referees, never added to the caster feed. */
export async function getOfficialMatchDossier(user,id) {
  try{return matchDossier(user,id);}catch(error){if(error.status!==404||(!user?.is_admin&&!user?.sections?.includes('arbitraje')))throw error;}
  const result=await getCompetitionData(user,{resource:'match',target_id:id});
  if(!result.dossier)throw integrationError(502,'CTP no ha devuelto el dossier histórico. Actualiza la conexión.');
  return matchDossier(user,id,{historical:true});
}

export async function getCaseData(user, query = {}) {
  if(!user?.is_admin&&!user?.sections?.includes('arbitraje'))throw integrationError(403,'Necesitas acceso de arbitraje.');
  const parsed=caseQueryParameters(query);
  const result=await request({action:'case_query',actor_id:getOperatorIdentity(user.id),...parsed});
  if(!Array.isArray(result.messages)||result.messages.length>50||result.messages.some(row=>!row||typeof row!=='object')
    ||(result.next_cursor!=null&&(typeof result.next_cursor!=='string'||result.next_cursor.length>160)))throw integrationError(502,'CTP ha devuelto una conversación no válida.');
  const item=parsed.resource==='incident'?result.incident:result.match;
  if(item?.id!==parsed.target_id||!Number.isSafeInteger(item.manager_version)||item.manager_version<1)throw integrationError(502,'CTP ha devuelto una versión de expediente no válida.');
  return rememberCaseData(parsed.resource,result);
}
export async function getOfficialIncident(user,id) {
  try{return incidentDetail(user,id);}catch(error){if(error.status!==404)throw error;}
  await getCaseData(user,{resource:'incident',target_id:id});
  return incidentDetail(user,id);
}

/** Administrative data stays server-to-server and is never a general SQL proxy. */
export async function getAdministrationData(user, query = {}) {
  if (!user?.is_admin) throw integrationError(403, 'Esta sección requiere administración CTP.');
  const body = administrationQuery(query);
  const result = await request({ ...body, actor_id: getOperatorIdentity(user.id) });
  if (result.resource !== body.resource || !Array.isArray(result.items) || result.items.length > body.filters.limit
    || result.items.some(item => !item || typeof item !== 'object' || Array.isArray(item))
    || !Number.isSafeInteger(result.total) || result.total < 0 || typeof result.has_more !== 'boolean') throw integrationError(502, 'CTP ha devuelto una página administrativa no válida.');
  const privateKeys = new Set(['password', 'password_hash', 'encrypted_password', 'access_token', 'refresh_token', 'service_role_key', 'client_secret', 'private_key', 'ctp_tokens']);
  const safe = value => {
    if (Array.isArray(value)) return value.every(safe);
    return !value || typeof value !== 'object' || Object.entries(value).every(([key, child]) => !privateKeys.has(key.toLowerCase()) && safe(child));
  };
  if (!safe(result)) throw integrationError(502, 'CTP ha devuelto campos privados no admitidos.');
  return rememberAdministrationData(result);
}

export async function getAdministrationService(user, service, payload) {
  if(service==='staff_alerts')return staffAlertsService(user,payload);
  if (!user?.is_admin) throw integrationError(403, 'Esta sección requiere administración CTP.');
  if (!['twitch','push','image','crm'].includes(service)) throw integrationError(400, 'Servicio no admitido.');
  const read = service === 'crm' ? crmIsRead(payload?.action) : service === 'push' || payload?.action === 'status';
  if (!read && !config.writes) throw integrationError(403, 'Los cambios oficiales están desactivados.');
  return request({action:'admin_service',actor_id:getOperatorIdentity(user.id),service,payload});
}

/**
 * Ruleta: lista de personas registradas en CTP. Se recarga sola, sin que nadie
 * tenga que abrir nada: el servidor la lee con la identidad CTP de una cuenta a
 * la que CTP deja consultar el directorio de staff (administración o
 * coordinación). Si CTP rechaza a una, prueba con la siguiente.
 */
export async function getRegisteredPlayers() {
  if (!config.configured) throw integrationError(503, 'Conexión con CTP sin configurar.');
  const readers = db.prepare(
    `SELECT u.id FROM users u JOIN operation_operator_identities o ON o.user_id = u.id
      WHERE u.active = 1 AND u.ctp_user_id IS NOT NULL AND o.external_id LIKE 'ctp:%'
        AND (u.ctp_role = 'admin' OR (u.ctp_role = 'staff' AND u.ctp_staff_kind = 'operations'))
      ORDER BY u.ctp_role = 'admin' DESC, u.last_login_at DESC`,
  ).all();
  let rejected = null;
  for (const reader of readers) {
    try {
      return await collectRegisteredPlayers(request, getOperatorIdentity(reader.id));
    } catch (error) {
      if (!error.remoteRejected) throw error;
      rejected = error;
    }
  }
  throw rejected || integrationError(503, 'Ninguna cuenta de administración o coordinación de CTP ha entrado aún en Manager.');
}

export const ctpBridgeConfigured = () => config.configured;

/** Coordination can manage staff grants without receiving the admin console. */
export async function getStaffDirectory(user, query) {
  if (!canManageStaff(user)) throw integrationError(403, 'La gestión de staff requiere administración o coordinación de CTP.');
  const payload = staffDirectoryQuery(query);
  const result = await request({ action: 'admin_service', actor_id: getOperatorIdentity(user.id), service: 'staff', payload });
  return staffDirectoryResponse(result, payload);
}

export async function setStaffAccess(user, userId, body) {
  if (!canManageStaff(user)) throw integrationError(403, 'La gestión de staff requiere administración o coordinación de CTP.');
  if (!config.writes) throw integrationError(403, 'Los cambios oficiales están desactivados.');
  const payload = staffAccessPayload(userId, body);
  const result = await request({ action: 'admin_service', actor_id: getOperatorIdentity(user.id), service: 'staff', payload });
  return staffAccessResponse(result, payload);
}

/** Referees read and answer a CTP ticket directly; CTP applies it at once and notifies the player. */
const canReferee = user => canAccess(user, 'arbitraje');
export async function getTicketThread(user, id) {
  if (!canReferee(user)) throw integrationError(403, 'Necesitas acceso de arbitraje.');
  const payload = { action: 'thread', ticket_id: ticketId(id) };
  const thread = ticketThreadResponse(await request({ action: 'admin_service', actor_id: getOperatorIdentity(user.id), service: 'tickets', payload }), payload.ticket_id);
  rememberTicketThread(thread);
  return thread;
}

export async function ticketAction(user, id, body) {
  if (!canReferee(user)) throw integrationError(403, 'Necesitas acceso de arbitraje.');
  if (!config.writes) throw integrationError(403, 'Los cambios oficiales están desactivados.');
  const payload = ticketActionPayload(id, body);
  const thread = ticketThreadResponse(await request({ action: 'admin_service', actor_id: getOperatorIdentity(user.id), service: 'tickets', payload }), payload.ticket_id, payload);
  rememberTicketThread(thread);
  return thread;
}

/** Administrators read and correct a CTP account's own profile data. */
export async function getCtpUserProfile(user, id) {
  if (!user?.is_admin || (user.auth_mode === 'ctp' && user.ctp_role !== 'admin')) throw integrationError(403, 'Esta sección requiere administración CTP.');
  const payload = { action: 'get', user_id: userProfileId(id) };
  return userProfileResponse(await request({ action: 'admin_service', actor_id: getOperatorIdentity(user.id), service: 'users', payload }), payload.user_id);
}

/** Administrators edit a club's profile (identity, description, page branding) from "Gestionar equipo". */
export async function updateCtpClub(user, id, body) {
  if (!user?.is_admin || (user.auth_mode === 'ctp' && user.ctp_role !== 'admin')) throw integrationError(403, 'manager.clubProfile.error.forbidden');
  if (!config.writes) throw integrationError(403, 'manager.clubProfile.error.writesDisabled');
  const payload = clubProfilePayload(id, body);
  return clubProfileResponse(await request({ action: 'admin_service', actor_id: getOperatorIdentity(user.id), service: 'clubs', payload }), payload.team_id);
}

/**
 * Administrators manage any club's roster: add or move players, remove them,
 * change roles, transfer the manager role, resolve requests, invite and dissolve.
 * CTP locks the club, checks the roster revision and audits the staff reason.
 */
export async function teamRosterService(user, operation, teamId, body = {}) {
  if (!user?.is_admin || (user.auth_mode === 'ctp' && user.ctp_role !== 'admin')) throw integrationError(403, 'manager.teamRoster.error.forbidden');
  const payload = operation === 'candidates' ? teamRosterQuery(body.query) : operation === 'get' ? teamRosterRead(teamId) : teamRosterPayload(teamId, body);
  if (!['candidates', 'get'].includes(operation) && !config.writes) throw integrationError(403, 'manager.teamRoster.error.writesDisabled');
  return teamRosterResponse(await request({ action: 'admin_service', actor_id: getOperatorIdentity(user.id), service: 'team_roster', payload }), payload);
}

/**
 * Live tournament control: administrators and referees correct results (the
 * bracket re-advances), entrants, participants, schedule and status. CTP
 * authorizes each call under the operator's own incident.resolve scope.
 */
const tournamentReads = createAuthorizedReads({ conflict: () => integrationError(409, 'manager.tournamentLive.error.conflict') });
async function tournamentRequest(user, tournamentId, payload, response, writing = false) {
  // Auth middleware has already checked the live CTP session. Resolve the actor
  // before sharing work, and keep the normal signed/nonce-checked SQL bridge.
  const actor = getOperatorIdentity(user.id);
  const send = async () => response(await request({ action: 'admin_service', actor_id: actor, service: 'tournament_live', payload }), payload);
  if (!writing) return tournamentReads.run(user, tournamentId, JSON.stringify([actor, payload]), send);
  tournamentReads.invalidate(tournamentId);
  try { return await send(); }
  finally { tournamentReads.invalidate(tournamentId); }
}

export async function tournamentLiveService(user, tournamentId, body = null, query = undefined, eligibleTeamsOnly = false) {
  if (!canReferee(user)) throw integrationError(403, 'manager.tournamentLive.error.forbidden');
  const payload = query !== undefined ? tournamentLiveQuery(tournamentId, query, eligibleTeamsOnly) : body === null ? tournamentLiveRead(tournamentId) : tournamentLivePayload(tournamentId, body);
  if (body !== null && !config.writes) throw integrationError(403, 'manager.tournamentLive.error.writesDisabled');
  return tournamentRequest(user, tournamentId, payload, tournamentLiveResponse, body !== null);
}

export async function tournamentRegistrationRoster(user, tournamentId, teamId) {
  if (!canReferee(user)) throw integrationError(403, 'manager.tournamentLive.error.forbidden');
  const payload = tournamentRegistrationRosterRead(tournamentId, teamId);
  return tournamentRequest(user, tournamentId, payload, tournamentLiveResponse);
}

/**
 * Referee match page: one match with its pick & ban and chat. Staff write in
 * the chat as themselves and prepare, open, reset or correct the veto directly.
 */
export async function tournamentScenarioService(user, tournamentId, count, body = null) {
  if (!user?.is_admin && (body !== null || !user?.sections?.some(section => ['operaciones','arbitraje'].includes(section)))) {
    throw tournamentScenarioError('forbidden', 403);
  }
  if (body !== null && !config.writes) throw tournamentScenarioError('forbidden', 403);
  const payload = tournamentScenarioPayload(tournamentId, count, body);
  if (body !== null) tournamentReads.invalidate(tournamentId);
  try {
    const result = await request({ action: 'admin_service', actor_id: getOperatorIdentity(user.id), service: 'tournament_scenarios', payload });
    return tournamentScenarioResponse(result, payload);
  } finally { if (body !== null) tournamentReads.invalidate(tournamentId); }
}

export async function tournamentArbitrationService(user, tournamentId) {
  if (!canReferee(user)) throw integrationError(403, 'manager.tournamentLive.error.forbidden');
  const payload = tournamentArbitrationRead(tournamentId);
  return tournamentRequest(user, tournamentId, payload, tournamentArbitrationResponse);
}

export async function tournamentLiveMatchService(user, tournamentId, matchId, body = null) {
  if (!canReferee(user)) throw integrationError(403, 'manager.tournamentLive.error.forbidden');
  const payload = body === null ? tournamentLiveMatchRead(tournamentId, matchId) : tournamentLiveMatchPayload(tournamentId, matchId, body);
  if (body !== null && !config.writes) throw integrationError(403, 'manager.tournamentLive.error.writesDisabled');
  return tournamentRequest(user, tournamentId, payload, tournamentLiveMatchResponse, body !== null);
}

export async function updateCtpUserProfile(user, id, body) {
  if (!user?.is_admin || (user.auth_mode === 'ctp' && user.ctp_role !== 'admin')) throw integrationError(403, 'Esta sección requiere administración CTP.');
  if (!config.writes) throw integrationError(403, 'Los cambios oficiales están desactivados.');
  const payload = userProfilePayload(id, body);
  return userProfileResponse(await request({ action: 'admin_service', actor_id: getOperatorIdentity(user.id), service: 'users', payload }), payload.user_id);
}

/**
 * Sanciones: referees and admins list who is sanctioned, search every CTP
 * account and apply a warning or a timed suspension. CTP authorizes each call
 * under the operator's own sanction scopes and applies it at once.
 */
const disciplineRequest = (user, payload) => request({ action: 'admin_service', actor_id: getOperatorIdentity(user.id), service: 'discipline', payload });
function requireDiscipline(user, write = false) {
  if (!canReferee(user)) throw integrationError(403, 'Las sanciones requieren acceso de arbitraje.');
  if (write && !config.writes) throw integrationError(403, 'Los cambios oficiales están desactivados.');
}
export async function getDisciplineOverview(user) {
  requireDiscipline(user);
  return disciplineOverviewResponse(await disciplineRequest(user, disciplineOverviewQuery()));
}
export async function getDisciplineUsers(user, query) {
  requireDiscipline(user);
  const payload = disciplineUsersQuery(query);
  return disciplineUsersResponse(await disciplineRequest(user, payload), payload);
}
export async function getDisciplineHistory(user, id) {
  requireDiscipline(user);
  const payload = disciplineHistoryQuery(id);
  return disciplineHistoryResponse(await disciplineRequest(user, payload), payload.user_id);
}
const DISCIPLINE_WRITES = Object.freeze({
  sanction: (id, body) => disciplineSanctionPayload(body),
  revoke: disciplineRevokePayload,
  review: disciplineReviewPayload,
  lift: disciplineLiftPayload,
});
export async function writeDiscipline(user, action, id, body) {
  requireDiscipline(user, true);
  if (!Object.hasOwn(DISCIPLINE_WRITES, action)) throw integrationError(400, 'Acción disciplinaria no admitida.');
  const payload = DISCIPLINE_WRITES[action](id, body);
  const result = disciplineWriteResponse(await disciplineRequest(user, payload));
  if (!result.replayed) {
    const item = result.item;
    auditDirectDecision(item.source === 'ranked_ban' ? 'ranked_ban' : 'sanction', item.id, `discipline.${action === 'sanction' ? item.kind : action}`, user,
      { subject_id: item.subject_id, subject_name: item.subject_name, ...(action === 'review' ? { decision: payload.decision } : {}) });
  }
  return result;
}

export async function getDisciplineAccess(user, id) {
  requireDiscipline(user);
  const payload = disciplineAccessQuery(id);
  return disciplineAccessResponse(await disciplineRequest(user, payload), payload.user_id);
}
/** Sign-in ban without closing the account (CTP 462): CTP checks the operator's sanction scopes. */
export async function writeDisciplineAccess(user, action, id, body) {
  requireDiscipline(user, true);
  const payload = action === 'access_ban' ? disciplineAccessBanPayload(id, body) : action === 'access_unban' ? disciplineAccessUnbanPayload(id, body) : null;
  if (!payload) throw integrationError(400, 'Acción disciplinaria no admitida.');
  const result = disciplineAccessWriteResponse(await disciplineRequest(user, payload), payload);
  if (!result.replayed) auditDirectDecision('administration', payload.user_id, `discipline.${action}`, user, { banned_until: result.banned_until });
  return result;
}

/** Administrators close a CTP player account; CTP decides between deletion and anonymisation. */
export async function deleteCtpUser(user, id, body) {
  if (!user?.is_admin || (user.auth_mode === 'ctp' && user.ctp_role !== 'admin')) throw integrationError(403, 'Esta sección requiere administración CTP.');
  if (!config.writes) throw integrationError(403, 'Los cambios oficiales están desactivados.');
  const payload = userDeletePayload(id, body);
  const result = userDeleteResponse(await request({ action: 'admin_service', actor_id: getOperatorIdentity(user.id), service: 'users', payload }), payload.user_id);
  auditDirectDecision('administration', payload.user_id, 'admin.user.delete', user, { mode: result.mode, kept: result.kept.length });
  return result;
}

/** Optional read polling only; writes always require a deliberate authenticated request. */
export function startOperationsSync({ interval = setInterval } = {}) {
  if (!config.configured || !config.pollMs) return null;
  const needsBootstrap = () => {
    const stored = getIntegrationStatus();
    return !Number.isFinite(Date.parse(stored.last_sync_at)) || !supportedActions(stored.supported_actions).length;
  };
  let retrySnapshotAt = 0;
  const refreshInBackground = async (incidents) => {
    if (activeSync || Date.now() < retrySnapshotAt) return;
    try {
      await startOperationsSnapshot(incidents);
      if (!needsBootstrap()) {
        retrySnapshotAt = 0;
        return;
      }
    } catch { /* The last usable copy stays in SQLite. */ }
    // Keep polling incidents even when the larger fallback fails to recover data.
    retrySnapshotAt = Date.now() + 2 * config.pollMs;
  };
  const poll = async () => {
    if (!config.snapshotOnDemand) {
      if (!activeSync) await syncOperations();
      return;
    }
    const incidents = syncIncidents();
    if (needsBootstrap()) await refreshInBackground(incidents);
    else if (!(await incidents)) await refreshInBackground(incidents);
    else retrySnapshotAt = 0;
  };
  if (config.snapshotOnDemand && needsBootstrap()) void poll().catch(() => {});
  const timer = interval(() => poll().catch(() => {}), config.pollMs);
  timer.unref();
  return timer;
}

// Read-only player context shares the authenticated caller and the HMAC bridge.
export const getPlayerWorkspace=createPlayerWorkspaceReader({request,actorFor:user=>getOperatorIdentity(user.id)});
/** Ranked report history and per-account reports (CTP 463), read-only. */
export const getRankedReports=createRankedReportsReader({request,actorFor:user=>getOperatorIdentity(user.id)});
export const getChallengeWorkspace = createChallengeWorkspaceReader({ request, actorFor: user => getOperatorIdentity(user.id) });

/**
 * Staff decides a challenge (award or cancel) from one of its tickets or from the
 * challenge workspace. CTP applies it at once and closes the challenge's open
 * tickets; there is no pending proposal to send afterwards.
 */
export async function resolveChallenge(user, challengeId, body) {
  if (!canReferee(user)) throw integrationError(403, 'manager.challenges.resolution.forbidden');
  if (!config.writes) throw integrationError(403, 'manager.challenges.resolution.writesDisabled');
  const command = challengeResolutionRequest(challengeId, body);
  const result = challengeResolutionResponse(await request({
    action: 'command', actor_id: getOperatorIdentity(user.id), command_id: command.command_id,
    type: 'incident.resolve', target_id: command.target_id, expected_version: command.expected_version, payload: command.payload,
  }), command);
  auditDirectDecision('challenge', command.challenge_id, `challenge.${command.decision}`, user,
    { command_id: command.command_id, target_id: command.target_id, status: result.status });
  return result;
}
