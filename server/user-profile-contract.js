import { HttpError } from './auth.js';
import { readImageInfo } from '../shared/image-format.js';

export const USER_PROFILE_FIELDS = Object.freeze(['username','email','gamertag','activision_id','platform','discord','twitter','bio','birthdate']);
export const USER_PLATFORMS = Object.freeze(['PC','PlayStation','Xbox','Switch','Movil','Otra']);
// Fixed machine codes from manager_update_user_profile; never relay SQL text.
export const USER_PROFILE_ERRORS = Object.freeze({
  user_profile_invalid: 'Los datos de la cuenta no son válidos.',
  user_profile_not_found: 'La cuenta ya no existe en CTP.',
  user_profile_conflict: 'La cuenta ha cambiado mientras la editabas. Vuelve a abrirla y repite el cambio.',
  user_profile_username_invalid: 'El nombre de usuario debe tener entre 3 y 20 caracteres: letras, números, espacios, puntos, guiones o guiones bajos.',
  user_profile_username_taken: 'Ese nombre de usuario ya lo usa otra cuenta.',
  user_profile_email_invalid: 'El correo no es válido.',
  user_profile_email_taken: 'Ese correo ya pertenece a otra cuenta.',
  user_profile_gamertag_invalid: 'El gamertag es obligatorio y admite hasta 50 caracteres.',
  user_profile_activision_invalid: 'El ActivisionID debe tener de 2 a 16 letras, números, espacios, puntos o guiones, y opcionalmente #número (Nombre#1234567).',
  user_profile_activision_taken: 'Ese ActivisionID ya está vinculado a otra cuenta.',
  user_profile_platform_invalid: 'Selecciona una plataforma válida.',
  user_profile_discord_invalid: 'El Discord admite hasta 100 caracteres.',
  user_profile_twitter_invalid: 'El usuario de X admite hasta 50 caracteres.',
  user_profile_bio_invalid: 'La biografía admite hasta 500 caracteres.',
  user_profile_birthdate_invalid: 'La fecha de nacimiento no es válida.',
  user_profile_duplicate: 'Otro dato de la cuenta ya está en uso. Revisa nombre, correo y ActivisionID.',
});
// Same rule as CTP PRO: 2-16 name characters and an optional #number.
export const ACTIVISION_ID = /^[\p{L}\p{N}\p{M} _.-]{2,16}(?:#[0-9]+)?$/u;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const fail = message => { throw new HttpError(400, message); };
const optional = (value, max) => value === null || typeof value === 'string' && value.length <= max;

export function userProfileId(id) {
  if (typeof id !== 'string' || !UUID.test(id)) fail('Selecciona una cuenta válida.');
  return id;
}

/** Only changed, known profile fields cross the bridge; role and stats keep their own flows. */
export function userProfilePayload(id, body = {}) {
  if (!object(body) || Object.keys(body).some(key => !['expected_version','changes'].includes(key))
    || !Number.isSafeInteger(body.expected_version) || body.expected_version < 1) fail('Vuelve a abrir la cuenta antes de guardar.');
  const changes = body.changes;
  if (!object(changes) || Object.keys(changes).some(key => !USER_PROFILE_FIELDS.includes(key))) fail('La solicitud contiene campos no admitidos.');
  const out = {};
  for (const [key, raw] of Object.entries(changes)) {
    const value = typeof raw === 'string' ? raw.trim() : raw;
    if (['username','email','gamertag','platform'].includes(key) && (typeof value !== 'string' || !value)) fail(USER_PROFILE_ERRORS[`user_profile_${key}_invalid`]);
    if (!optional(value, 500)) fail(USER_PROFILE_ERRORS.user_profile_invalid);
    if (key === 'username' && (value.length < 3 || value.length > 20 || !/^[\p{L}\p{N}_.\- ]+$/u.test(value))) fail(USER_PROFILE_ERRORS.user_profile_username_invalid);
    if (key === 'email' && (value.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value))) fail(USER_PROFILE_ERRORS.user_profile_email_invalid);
    if (key === 'gamertag' && value.length > 50) fail(USER_PROFILE_ERRORS.user_profile_gamertag_invalid);
    if (key === 'activision_id' && value && !ACTIVISION_ID.test(value)) fail(USER_PROFILE_ERRORS.user_profile_activision_invalid);
    if (key === 'platform' && !USER_PLATFORMS.includes(value)) fail(USER_PROFILE_ERRORS.user_profile_platform_invalid);
    if (key === 'birthdate' && value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(USER_PROFILE_ERRORS.user_profile_birthdate_invalid);
    out[key] = value === '' ? null : value;
  }
  if (!Object.keys(out).length) fail('No hay cambios que guardar.');
  return { action: 'update', user_id: userProfileId(id), expected_version: body.expected_version, changes: out };
}

export function userProfileResponse(value, id) {
  const text = (field, max) => value[field] === null || typeof value[field] === 'string' && value[field].length <= max;
  if (!object(value) || value.id !== id || typeof value.username !== 'string' || !text('email', 320) || typeof value.gamertag !== 'string'
    || !text('activision_id', 40) || !USER_PLATFORMS.includes(value.platform) || !text('discord', 200) || !text('twitter', 100) || !text('bio', 2000)
    || !text('birthdate', 10) || !['player','referee','admin'].includes(value.role) || !Number.isSafeInteger(value.manager_version)
    || value.changed !== undefined && !(Array.isArray(value.changed) && value.changed.every(field => USER_PROFILE_FIELDS.includes(field)))) {
    throw new HttpError(502, 'CTP ha devuelto una cuenta no válida.');
  }
  const out = {};
  for (const key of ['id','username','email','gamertag','activision_id','platform','discord','twitter','bio','birthdate','role','avatar','created_at','manager_version']) out[key] = value[key] ?? null;
  out.email_confirmed = value.email_confirmed === true;
  if (value.changed) out.changed = value.changed;
  return out;
}

// Profile photo: the browser prepares a static WebP with the web's own limits
// (fitted in 1200 x 1600, at most 2 MiB); CTP checks the same bytes again.
export const USER_AVATAR_LIMITS = Object.freeze({ maxBytes: 2 * 1024 * 1024, maxWidth: 1200, maxHeight: 1600 });
const AVATAR_BASE64_LIMIT = 4 * Math.ceil(USER_AVATAR_LIMITS.maxBytes / 3);
// Fixed CTP machine codes of the photo flow, as translation keys of the account sheet.
export const USER_AVATAR_ERRORS = Object.freeze({
  user_profile_invalid: 'manager.userAvatar.error.invalid',
  user_profile_not_found: 'manager.userAvatar.error.notFound',
  user_profile_conflict: 'manager.userAvatar.error.conflict',
  user_profile_account_closed: 'manager.userAvatar.error.closed',
  user_profile_avatar_invalid: 'manager.userAvatar.error.image',
  user_profile_avatar_missing: 'manager.userAvatar.error.image',
});
const avatarFail = (key, status = 400) => { throw new HttpError(status, key); };

/** A versioned request for one account; request_id names the stored object, so a retry stores nothing twice. */
function avatarRequest(id, body, keys) {
  if (typeof id !== 'string' || !UUID.test(id)) avatarFail('manager.userAvatar.error.invalid');
  if (!object(body) || Object.keys(body).length !== keys.length || keys.some(key => !Object.hasOwn(body, key))
    || !Number.isSafeInteger(body.expected_version) || body.expected_version < 1
    || typeof body.request_id !== 'string' || !UUID.test(body.request_id)) avatarFail('manager.userAvatar.error.reopen');
  return { user_id: id.toLowerCase(), expected_version: body.expected_version, request_id: body.request_id.toLowerCase() };
}

/** Upload or replace: only a canonical base64 static WebP within the limits crosses the bridge. */
export function userAvatarPayload(id, body = {}) {
  const request = avatarRequest(id, body, ['expected_version','request_id','content_type','base64']);
  const { base64 } = body;
  if (body.content_type !== 'image/webp' || typeof base64 !== 'string' || base64.length < 16 || base64.length > AVATAR_BASE64_LIMIT
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) avatarFail('manager.userAvatar.error.image');
  const bytes = Buffer.from(base64, 'base64');
  let info = null;
  try { if (bytes.toString('base64') === base64) info = readImageInfo(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), 'image/webp'); }
  catch { info = null; }
  if (!info || bytes.length > USER_AVATAR_LIMITS.maxBytes || info.mime !== 'image/webp' || info.animated || !info.width || !info.height
    || info.width > USER_AVATAR_LIMITS.maxWidth || info.height > USER_AVATAR_LIMITS.maxHeight) avatarFail('manager.userAvatar.error.image');
  return { action: 'avatar_set', ...request, content_type: 'image/webp', base64 };
}

/** Remove: the account goes back to the default avatar. */
export function userAvatarRemovePayload(id, body = {}) {
  return { action: 'avatar_remove', ...avatarRequest(id, body, ['expected_version','request_id']) };
}

/** The account as CTP returns it after the change; only "avatar" can have changed. */
export function userAvatarResponse(value, id) {
  if (!object(value) || typeof value.avatar !== 'string' || !value.avatar || value.avatar.length > 1024
    || value.changed !== undefined && !(Array.isArray(value.changed) && value.changed.every(field => field === 'avatar'))
    || value.storage_cleaned !== undefined && typeof value.storage_cleaned !== 'boolean') avatarFail('manager.userAvatar.error.response', 502);
  const profile = { ...value };
  delete profile.changed; delete profile.storage_cleaned;
  let out;
  try { out = userProfileResponse(profile, id); } catch { avatarFail('manager.userAvatar.error.response', 502); }
  if (value.changed) out.changed = value.changed;
  return out;
}
