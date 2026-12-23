import crypto from 'node:crypto';

export class CtpAuthError extends Error {
  constructor(status, code) { super(code); this.status = status; }
}
const fail = (status, code) => { throw new CtpAuthError(status, code); };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function ctpAuthConfig(env = process.env) {
  const mode = env.CTP_AUTH_MODE || 'local';
  if (!['local', 'ctp'].includes(mode)) throw new Error('CTP_AUTH_MODE debe ser local o ctp.');
  const devSetting = env.CTP_DEV_LOCAL_AUTH ?? 'false';
  if (!['true', 'false'].includes(devSetting)) throw new Error('CTP_DEV_LOCAL_AUTH debe ser true o false.');
  const devLocal = devSetting === 'true';
  if (devLocal && (env.PUBLIC_ORIGIN || mode !== 'ctp')) throw new Error('La autenticación DEV local requiere CTP_AUTH_MODE=ctp y ningún PUBLIC_ORIGIN.');
  if (mode === 'local') return { mode };
  const origin = env.CTP_AUTH_URL;
  if (devLocal) {
    // Literal loopback only: reject DNS aliases, alternative IP encodings and
    // URL normalization. Auth, web and bridge still share one exact origin.
    let local;
    try { local = new URL(origin); } catch { /* validated below */ }
    if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[1-9][0-9]{0,4}$/.test(origin || '')
      || !local?.port || local.origin !== origin) throw new Error('CTP_AUTH_URL en DEV requiere HTTP de loopback literal con puerto explícito.');
  } else if (!['https://pre.playctp.com', 'https://playctp.com'].includes(origin)) {
    throw new Error('CTP_AUTH_URL requiere el origen HTTPS exacto de CTP.');
  }
  let operations;
  try { operations = new URL(env.CTP_OPERATIONS_URL); } catch { /* validated below */ }
  if (env.CTP_WEB_ORIGIN !== origin || operations?.origin !== origin || operations.username || operations.password
    || operations.pathname !== '/functions/v1/manager-operations' || operations.search || operations.hash) throw new Error('Autenticación, web y puente de Manager deben usar el mismo entorno CTP.');
  const anon = env.CTP_AUTH_ANON_KEY || '';
  let payload;
  try { payload = JSON.parse(Buffer.from(anon.split('.')[1], 'base64url')); } catch { /* validated below */ }
  if (payload?.role !== 'anon' || !Number.isFinite(payload.exp) || payload.exp * 1000 <= Date.now()) throw new Error('CTP_AUTH_ANON_KEY requiere la clave pública anon vigente.');
  const raw = env.CTP_AUTH_TOKEN_KEY || '';
  const key = Buffer.from(raw, 'base64url');
  if (!/^[A-Za-z0-9_-]{43}$/.test(raw) || key.length !== 32 || key.toString('base64url') !== raw) throw new Error('CTP_AUTH_TOKEN_KEY requiere 32 bytes aleatorios en base64url.');
  if (raw === env.CTP_OPERATIONS_TOKEN || raw === env.CTP_SIGNING_SECRET) throw new Error('La clave de sesión debe ser independiente de las credenciales del puente.');
  const required = env.CTP_AUTH_CAPTCHA_REQUIRED || 'false';
  const siteKey = env.CTP_AUTH_CAPTCHA_SITE_KEY || '';
  if (!['true', 'false'].includes(required) || (siteKey && !/^[A-Za-z0-9_-]{10,100}$/.test(siteKey))
    || required === 'true' && !siteKey) throw new Error('Configura la clave pública de Turnstile antes de exigir la verificación de CTP.');
  return { mode, origin, anon, key, captcha: { required: required === 'true', siteKey: siteKey || null } };
}

/** Public widget configuration only. The native CTP Auth service verifies tokens. */
export function publicCtpAuthConfig(config) {
  return { provider: config.mode === 'ctp' ? 'ctp' : 'local', captcha: {
    required: config.mode === 'ctp' && config.captcha?.required === true,
    siteKey: config.mode === 'ctp' ? config.captcha?.siteKey || null : null,
  } };
}

function captchaToken(value, required) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || !value || value.length > 2048 || /\s/.test(value)) fail(400, 'captcha_failed');
  return value;
}

export function encryptTokens(key, tokens, associatedData) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(associatedData));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(tokens)), cipher.final()]);
  return ['v1', iv.toString('base64url'), ciphertext.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
}

export function decryptTokens(key, encrypted, associatedData) {
  try {
    const [version, rawIv, rawCiphertext, rawTag, extra] = String(encrypted).split('.');
    if (version !== 'v1' || extra || !rawIv || !rawCiphertext || !rawTag) throw new Error();
    const iv = Buffer.from(rawIv, 'base64url'), tag = Buffer.from(rawTag, 'base64url');
    if (iv.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(associatedData));
    decipher.setAuthTag(tag);
    const tokens = JSON.parse(Buffer.concat([decipher.update(Buffer.from(rawCiphertext, 'base64url')), decipher.final()]));
    if (!uuid.test(tokens.subject) || typeof tokens.accessToken !== 'string' || !tokens.accessToken
      || typeof tokens.refreshToken !== 'string' || !tokens.refreshToken || !Number.isFinite(tokens.expiresAt)) throw new Error();
    return tokens;
  } catch { fail(401, 'invalid_session'); }
}

export function validateIdentity(value, expectedSubject) {
  if (!value || !uuid.test(value.ctp_user_id) || value.ctp_user_id !== expectedSubject
    || !['admin', 'referee', 'staff'].includes(value.role) || value.actor_id !== `ctp:${expectedSubject}`
    || typeof value.username !== 'string' || !value.username.trim() || value.username.length > 100
    || !Array.isArray(value.scopes) || !value.scopes.length || value.scopes.some(scope => typeof scope !== 'string' || scope.length > 100)) fail(403, 'staff_only');
  // Organisational access is an explicit CTP grant, separate from game roles.
  if (value.role === 'staff'
    ? !['operations', 'referee', 'production', 'caster', 'communications', 'clubs', 'executive'].includes(value.staff_kind)
      || value.scopes.length !== 1 || value.scopes[0] !== 'staff.access'
    : value.scopes.includes('staff.access') || value.staff_kind !== undefined) fail(403, 'staff_only');
  return value;
}

export function createCtpAuthClient(config, fetchImpl = fetch) {
  async function readJson(response) {
    if (!/^application\/json\b/i.test(response.headers.get('content-type') || '')) fail(503, 'ctp_unavailable');
    const reader = response.body?.getReader();
    if (!reader) fail(503, 'ctp_unavailable');
    const chunks = []; let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        total += value.length; if (total > 65536) fail(503, 'ctp_unavailable');
        chunks.push(Buffer.from(value));
      }
    } finally { await reader.cancel().catch(() => {}); }
    return JSON.parse(Buffer.concat(chunks));
  }

  async function request(endpoint, body, accessToken) {
    let response;
    try {
      response = await fetchImpl(config.origin + endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { apikey: config.anon, 'Content-Type': 'application/json', 'X-Supabase-Api-Version': '2024-01-01', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        // Read only the bounded native error code; provider messages and tokens
        // never become Manager error text. No separate siteverify consumption.
        if (response.status === 400 && endpoint === '/auth/v1/token?grant_type=password') {
          let error;
          try { error = await readJson(response); }
          catch { await response.body?.cancel().catch(() => {}); /* generic rejection below */ }
          if (error?.code === 'captcha_failed' || error?.error_code === 'captcha_failed') fail(400, 'captcha_failed');
        } else await response.body?.cancel();
        if ([400, 401].includes(response.status)) fail(401, 'invalid_credentials');
        if (response.status === 403) fail(403, 'staff_only');
        if (response.status === 429) fail(429, 'rate_limited');
        fail(503, 'ctp_unavailable');
      }
      return await readJson(response);
    } catch (error) {
      if (error instanceof CtpAuthError) throw error;
      fail(503, 'ctp_unavailable');
    }
  }

  function tokens(value, previousSubject) {
    const expiresAt = Number.isFinite(value.expires_at) ? value.expires_at * 1000 : Date.now() + Number(value.expires_in) * 1000;
    if (!uuid.test(value.user?.id) || (previousSubject && value.user.id !== previousSubject)
      || typeof value.access_token !== 'string' || !value.access_token || value.access_token.length > 16384
      || typeof value.refresh_token !== 'string' || !value.refresh_token || value.refresh_token.length > 4096
      || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) fail(401, 'invalid_session');
    return { subject: value.user.id, accessToken: value.access_token, refreshToken: value.refresh_token, expiresAt };
  }

  return {
    async login(email, password, proof) {
      const token = captchaToken(proof, config.captcha?.required === true);
      if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254
        || typeof password !== 'string' || !password || password.length > 1024) fail(401, 'invalid_credentials');
      return tokens(await request('/auth/v1/token?grant_type=password', { email: email.trim().toLowerCase(), password,
        ...(token ? { gotrue_meta_security: { captcha_token: token } } : {}) }));
    },
    async refresh(previous) {
      return tokens(await request('/auth/v1/token?grant_type=refresh_token', { refresh_token: previous.refreshToken }), previous.subject);
    },
    async identity(session) {
      return validateIdentity(await request('/rest/v1/rpc/manager_link_own_identity', {}, session.accessToken), session.subject);
    },
    // Entrevista del directo (SQL 482): la base solo deja a admins y árbitros; se llama con la sesión CTP del propio staff.
    async liveInterview(session, action, body = {}) {
      if (!['live_interview_board', 'live_interview_pick'].includes(action)) fail(400, 'invalid_action');
      let response;
      try {
        response = await fetchImpl(config.origin + '/rest/v1/rpc/' + action, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
          headers: { apikey: config.anon, 'Content-Type': 'application/json', Authorization: `Bearer ${session.accessToken}` },
          body: JSON.stringify(body),
        });
      } catch { fail(503, 'ctp_unavailable'); }
      let data = null;
      try { data = await readJson(response); } catch { /* bounded error below */ }
      if (response.ok) return data;
      const message = typeof data?.message === 'string' ? data.message : '';
      if (response.status === 401 || response.status === 403 || message === 'interview.staff') fail(403, 'staff_only');
      if (message === 'interview.notLive') fail(409, 'not_live');
      if (message === 'interview.notInSide') fail(400, 'not_in_side');
      if (response.status === 404) fail(501, 'not_installed');
      fail(503, 'ctp_unavailable');
    },
    // Resultados mapa a mapa (SQL 484): igual, con la sesión del propio árbitro. El código del error dice qué ha fallado.
    async refereeMaps(session, action, body = {}) {
      if (!['referee_map_results_board', 'referee_map_result_save'].includes(action)) fail(400, 'invalid_action');
      let response;
      try {
        response = await fetchImpl(config.origin + '/rest/v1/rpc/' + action, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
          headers: { apikey: config.anon, 'Content-Type': 'application/json', Authorization: `Bearer ${session.accessToken}` },
          body: JSON.stringify(body),
        });
      } catch { fail(503, 'ctp_unavailable'); }
      let data = null;
      try { data = await readJson(response); } catch { /* bounded error below */ }
      if (response.ok && Array.isArray(data?.matches)) return data;
      const message = typeof data?.message === 'string' ? data.message : '';
      if (['maps.changed', 'maps.official', 'maps.notOpen', 'maps.decided', 'maps.order'].includes(message)) fail(409, message);
      if (['maps.score', 'maps.map'].includes(message)) fail(400, message);
      if (message === 'maps.ownMatch') fail(403, message);
      if (response.status === 401 || response.status === 403 || message === 'maps.staff') fail(403, 'maps.staff');
      if (response.status === 404) fail(501, 'not_installed');
      fail(503, 'ctp_unavailable');
    },
  };
}
