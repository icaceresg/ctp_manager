import { useRef, useState } from 'react';
import { ImageUp, LoaderCircle, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { useApp } from '../context.jsx';
import { translate } from '../i18n/runtime.js';
import { prepareWebImage, WEB_IMAGE_SPECS } from '../webImageUpload.js';
import { avatarGlyph, avatarPhotoUrl, userAvatarError } from './userAvatarModel.js';

/* i18n-code: browser file input filter, the web's own source formats. */
export const USER_AVATAR_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif';

/**
 * Profile photo of a CTP account. Unlike the fields below it, a photo change
 * is applied in CTP at once: CTP stores the WebP, versions the account and
 * audits who changed it.
 */
export default function UserAvatarSection({ profile, onChanged, onConflict }) {
  const { toast } = useApp();
  const input = useRef(null);
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [confirming, setConfirming] = useState(false);
  const photo = avatarPhotoUrl(profile.avatar);
  const name = profile.username;

  async function apply(kind, send) {
    setBusy(kind); setError('');
    try {
      const next = await send();
      onChanged(next);
      toast(translate(kind === 'remove' ? 'manager.userAvatar.removed' : 'manager.userAvatar.saved', { name }));
    } catch (cause) {
      setError(userAvatarError(cause));
      if (cause?.status === 409) onConflict();
    } finally { setBusy(''); setConfirming(false); }
  }
  function pick(event) {
    const file = event.target.files?.[0]; event.target.value = '';
    if (!file || busy) return;
    apply('upload', async () => {
      const prepared = await prepareWebImage(file, WEB_IMAGE_SPECS.avatar);
      return api.post(`/administration/users/${profile.id}/avatar`, { expected_version: profile.manager_version,
        request_id: crypto.randomUUID(), content_type: prepared.contentType, base64: prepared.base64 });
    });
  }
  const remove = () => apply('remove', () => api.post(`/administration/users/${profile.id}/avatar/remove`,
    { expected_version: profile.manager_version, request_id: crypto.randomUUID() }));

  return <section className="ua-photo" aria-labelledby="ua-photo-title" aria-busy={Boolean(busy)}>
    <div className="ua-photo-frame">
      {photo ? <img src={photo} alt={translate('manager.userAvatar.alt', { name })} /> : <span aria-hidden="true">{avatarGlyph(profile)}</span>}
    </div>
    <div className="ua-photo-body">
      <strong id="ua-photo-title">{translate('manager.userAvatar.title')}</strong>
      <small className="muted">{translate(photo ? 'manager.userAvatar.current' : 'manager.userAvatar.none')}</small>
      {confirming
        ? <div className="ua-photo-confirm" role="group" aria-label={translate('manager.userAvatar.remove')}>
          <span>{translate('manager.userAvatar.confirmRemove', { name })}</span>
          <span className="op-actions">
            <button type="button" className="btn danger sm" disabled={Boolean(busy)} onClick={remove}>
              {busy === 'remove' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Trash2 size={14} aria-hidden="true" />}
              {busy === 'remove' ? translate('manager.userAvatar.removing') : translate('manager.userAvatar.confirm')}
            </button>
            <button type="button" className="btn sm" disabled={Boolean(busy)} onClick={() => setConfirming(false)}>{translate('manager.userAvatar.cancel')}</button>
          </span>
        </div>
        : <span className="op-actions">
          <button type="button" className="btn sm" disabled={Boolean(busy)} onClick={() => input.current?.click()}>
            {busy === 'upload' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <ImageUp size={14} aria-hidden="true" />}
            {busy === 'upload' ? translate('manager.userAvatar.uploading') : translate(photo ? 'manager.userAvatar.replace' : 'manager.userAvatar.upload')}
          </button>
          <input ref={input} type="file" accept={USER_AVATAR_ACCEPT} hidden tabIndex={-1} disabled={Boolean(busy)} onChange={pick} />
          {photo && <button type="button" className="btn ghost sm" disabled={Boolean(busy)} onClick={() => { setError(''); setConfirming(true); }}>
            <Trash2 size={14} aria-hidden="true" /> {translate('manager.userAvatar.remove')}</button>}
        </span>}
      <small className="muted">{translate('manager.userAvatar.hint')}</small>
      {error && <small className="op-error" role="alert">{error}</small>}
    </div>
  </section>;
}
