import { translate } from '../i18n/runtime.js';

/** A stored photo is an HTTPS address (or a loopback DEV address); anything else is the default avatar. */
export function avatarPhotoUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 1024) return null;
  try {
    const url = new URL(value);
    const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return (url.protocol === 'https:' || loopback) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/** What the sheet shows without a photo: the account's own glyph, else its initial. */
export function avatarGlyph(profile) {
  const value = typeof profile?.avatar === 'string' ? profile.avatar.trim() : '';
  if (value && !avatarPhotoUrl(value) && [...value].length <= 4 && !/[\s<>]/.test(value)) return value;
  return [...(profile?.username || '?')][0].toUpperCase();
}

/**
 * Server and CTP failures of the photo flow arrive as translation keys; the
 * shared transport's generic failures are summarised by status. Errors of the
 * browser image preparation are already translated.
 */
export function userAvatarError(cause) {
  const message = cause?.message;
  if (typeof message === 'string' && message.startsWith('manager.userAvatar.')) {
    try { return translate(message); } catch { /* Unknown key: summarise below. */ }
  }
  const status = cause?.status;
  if (status === 409) return translate('manager.userAvatar.error.conflict');
  if (status === 401 || status === 403) return translate('manager.userAvatar.error.forbidden');
  if (status >= 400 && status < 500) return translate('manager.userAvatar.error.rejected');
  if (status >= 500) return translate('manager.userAvatar.error.unavailable');
  return typeof message === 'string' && message && !message.startsWith('manager.') ? message : translate('manager.userAvatar.error.unavailable');
}
