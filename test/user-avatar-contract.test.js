import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareWebImage, WEB_IMAGE_SPECS } from '../client/src/webImageUpload.js';
import { avatarGlyph, avatarPhotoUrl, userAvatarError } from '../client/src/pages/userAvatarModel.js';
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctp-avatar-contract-'));
process.env.DATA_DIR = temp; process.env.DB_PATH = path.join(temp, 'avatar.db');
const { USER_AVATAR_ERRORS, USER_AVATAR_LIMITS, userAvatarPayload, userAvatarRemovePayload, userAvatarResponse } = await import('../server/user-profile-contract.js');
const { db } = await import('../server/db.js');
after(() => { db.close(); fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }); });

const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const id = randomUUID(), request = randomUUID();
// RIFF/WEBP with a VP8X header (and an ANIM chunk when animated); enough for the binary reader.
function webp(width, height, animated = false) {
  const chunks = [Buffer.from('VP8X'), Buffer.from([10,0,0,0, animated ? 2 : 0,0,0,0]), Buffer.alloc(6)];
  chunks[2].writeUIntLE(width-1,0,3); chunks[2].writeUIntLE(height-1,3,3);
  if (animated) chunks.push(Buffer.from('ANIM'), Buffer.from([6,0,0,0]), Buffer.alloc(6));
  const body = Buffer.concat([Buffer.from('WEBP'), ...chunks]), head = Buffer.alloc(8);
  head.write('RIFF'); head.writeUInt32LE(body.length,4);
  return Buffer.concat([head, body]);
}
function png(width, height, animated = false) {
  const bytes = new Uint8Array(animated ? 53 : 33), view = new DataView(bytes.buffer);
  bytes.set([137,80,78,71,13,10,26,10]); view.setUint32(8,13);
  bytes.set([73,72,68,82],12); view.setUint32(16,width); view.setUint32(20,height); bytes.set([8,6],24);
  if (animated) { view.setUint32(33,8); bytes.set([97,99,84,76],37); }
  return bytes;
}
// Injected decoder and encoder: they exercise the orchestration, not browser decoding.
function fixture(width, height) {
  const record = { draw: [], encodes: [], decoded: 0 };
  const canvas = { width: 0, height: 0, getContext() { return { drawImage(...args) { record.draw.push(args); } }; },
    toBlob(callback, type, quality) { record.encodes.push({ type, quality }); callback(new Blob([webp(canvas.width, canvas.height)], { type })); } };
  return { record, dependencies: { decode: async () => { record.decoded++; return { width, height, close() {} }; }, makeCanvas: () => canvas,
    encodeWebpFallback: async () => { throw new Error('synthetic_fallback_unavailable'); } } };
}
const file = (bytes, type) => new File([bytes], 'synthetic-photo', { type });

test('the Manager prepares a profile photo with the web limits: 8 MB source, 1200 x 1600 and the first frame', async () => {
  assert.deepEqual(USER_AVATAR_LIMITS, { maxBytes: 2 * 1024 * 1024, maxWidth: 1200, maxHeight: 1600 });
  for (const [width, height, expected] of [[3000, 4000, [1200, 1600]], [4000, 1000, [1200, 300]], [600, 2400, [400, 1600]]]) {
    const image = fixture(width, height);
    const out = await prepareWebImage(file(png(width, height), 'image/png'), WEB_IMAGE_SPECS.avatar, image.dependencies);
    assert.deepEqual([out.width, out.height], expected); assert.equal(out.contentType, 'image/webp');
  }
  // Animations use their first frame, as on the web, and are always encoded again as a static WebP.
  for (const source of [file(webp(100, 50, true), 'image/webp'), file(png(100, 50, true), 'image/png')]) {
    const image = fixture(100, 50);
    const out = await prepareWebImage(source, WEB_IMAGE_SPECS.avatar, image.dependencies);
    assert.equal(out.contentType, 'image/webp'); assert.equal(image.record.encodes[0].type, 'image/webp');
  }
  // Other resources keep their stricter static rule and 12 MB source limit.
  await assert.rejects(prepareWebImage(file(webp(100, 50, true), 'image/webp'), WEB_IMAGE_SPECS.map, fixture(100, 50).dependencies), /imagen estática/);
  const big = { size: 8 * 1024 * 1024 + 1, type: 'image/png' }, image = fixture(4, 4);
  await assert.rejects(prepareWebImage(big, WEB_IMAGE_SPECS.avatar, image.dependencies), /La foto de origen admite hasta 8 MB/);
  await assert.rejects(prepareWebImage({ ...big, size: 12 * 1024 * 1024 + 1 }, WEB_IMAGE_SPECS.map, image.dependencies), /La imagen de origen admite hasta 12 MB/);
  assert.equal(image.record.decoded, 0);
});

test('the photo request admits only a canonical static WebP within the limits for one versioned account', () => {
  const base64 = webp(1200, 1600).toString('base64');
  assert.deepEqual(userAvatarPayload(id, { expected_version: 4, request_id: request.toUpperCase(), content_type: 'image/webp', base64 }),
    { action: 'avatar_set', user_id: id, expected_version: 4, request_id: request, content_type: 'image/webp', base64 });
  assert.deepEqual(userAvatarRemovePayload(id, { expected_version: 4, request_id: request }),
    { action: 'avatar_remove', user_id: id, expected_version: 4, request_id: request });
  const image = bytes => ({ expected_version: 4, request_id: request, content_type: 'image/webp', base64: Buffer.from(bytes).toString('base64') });
  for (const body of [image(webp(1201, 1)), image(webp(1, 1601)), image(webp(40, 20, true)), image(png(40, 20)), image(Buffer.concat([webp(40, 20), Buffer.from([0])])),
    { ...image(webp(40, 20)), content_type: 'image/png' }, { ...image(webp(40, 20)), base64: 'QUJD' }, { ...image(webp(40, 20)), base64: 'not base64 at all!' },
    { ...image(webp(40, 20)), base64: 'A'.repeat(4 * Math.ceil(USER_AVATAR_LIMITS.maxBytes / 3) + 4) }])
    assert.throws(() => userAvatarPayload(id, body), error => error.status === 400 && error.message === 'manager.userAvatar.error.image');
  for (const body of [{ ...image(webp(40, 20)), expected_version: 0 }, { ...image(webp(40, 20)), request_id: 'nope' }, { ...image(webp(40, 20)), extra: 1 },
    { expected_version: 4, request_id: request }, null])
    assert.throws(() => userAvatarPayload(id, body), error => error.status === 400 && error.message === 'manager.userAvatar.error.reopen');
  assert.throws(() => userAvatarRemovePayload(id, { expected_version: 4, request_id: request, base64: 'x' }), /reopen/);
  assert.throws(() => userAvatarPayload('nope', image(webp(40, 20))), /error\.invalid/);
});

test('the account CTP returns may only have changed its photo', () => {
  const account = { id, username: 'Jugador', email: null, gamertag: 'Jugador', activision_id: null, platform: 'PC', discord: null, twitter: null,
    bio: null, birthdate: null, role: 'player', avatar: 'https://playctp.com/storage/v1/object/public/avatars/x.webp', created_at: '2026-12-01T00:00:00Z', manager_version: 5 };
  const out = userAvatarResponse({ ...account, changed: ['avatar'], storage_cleaned: true }, id);
  assert.equal(out.avatar, account.avatar); assert.deepEqual(out.changed, ['avatar']); assert.equal('storage_cleaned' in out, false);
  for (const value of [{ ...account, changed: ['email'] }, { ...account, avatar: '' }, { ...account, avatar: null }, { ...account, storage_cleaned: 'yes' },
    { ...account, id: randomUUID() }, { ...account, manager_version: '5' }])
    assert.throws(() => userAvatarResponse(value, id), error => error.status === 502 && error.message === 'manager.userAvatar.error.response');
});

test('the sheet shows only HTTPS or local DEV photos and summarises failures in the interface language', () => {
  assert.equal(avatarPhotoUrl('https://playctp.com/storage/v1/object/public/avatars/a/b.webp'), 'https://playctp.com/storage/v1/object/public/avatars/a/b.webp');
  assert.equal(avatarPhotoUrl('http://127.0.0.1:58021/storage/v1/object/public/avatars/a/b.webp'), 'http://127.0.0.1:58021/storage/v1/object/public/avatars/a/b.webp');
  for (const value of ['🎮', '', null, 'http://playctp.com/x.webp', 'javascript:alert(1)', 'https://user:pass@playctp.com/x.webp', 'data:image/webp;base64,AAAA'])
    assert.equal(avatarPhotoUrl(value), null, String(value));
  assert.equal(avatarGlyph({ avatar: '🎮', username: 'jugador' }), '🎮');
  assert.equal(avatarGlyph({ avatar: '<img src=x>', username: 'jugador' }), 'J');
  assert.equal(avatarGlyph({ avatar: 'https://playctp.com/x.webp', username: 'ñandú' }), 'Ñ');
  assert.equal(userAvatarError(new Error('manager.userAvatar.error.closed')), 'La cuenta está cerrada; su foto no se puede cambiar.');
  assert.equal(userAvatarError(Object.assign(new Error('El estado oficial ha cambiado.'), { status: 409 })), 'La cuenta ha cambiado mientras la editabas. Se ha vuelto a cargar: repite el cambio.');
  assert.equal(userAvatarError(Object.assign(new Error('CTP no está disponible.'), { status: 502 })), 'CTP no está disponible. Vuelve a intentarlo en unos minutos.');
  assert.equal(userAvatarError(Object.assign(new Error('Prohibido'), { status: 403 })), 'Cambiar la foto de una cuenta requiere administración CTP.');
  assert.equal(userAvatarError(Object.assign(new Error('CTP ha rechazado la solicitud.'), { status: 422 })), 'CTP ha rechazado el cambio. Revisa la cuenta y vuelve a intentarlo.');
  assert.equal(userAvatarError(new Error('La foto de origen admite hasta 8 MB.')), 'La foto de origen admite hasta 8 MB.');
  assert.equal(userAvatarError(new Error('manager.userAvatar.error.unknownKey')), 'CTP no está disponible. Vuelve a intentarlo en unos minutos.');
});

test('every photo text exists in the six languages with the same placeholders', () => {
  const catalogues = Object.fromEntries(['es', 'en', 'it', 'fr', 'pt', 'de'].map(language => [language, JSON.parse(read(`client/src/i18n/locales/${language}.json`))]));
  const keys = Object.keys(catalogues.es).filter(key => key.startsWith('manager.userAvatar.')).sort();
  const sources = ['client/src/pages/UserAvatarSection.jsx', 'client/src/pages/userAvatarModel.js', 'client/src/webImageUpload.js',
    'server/user-profile-contract.js', 'server/integration.js'].map(read).join('\n');
  const used = new Set([...sources.matchAll(/'(manager\.userAvatar\.[A-Za-z.]+)'/g)].map(match => match[1]));
  for (const key of ['manager.userAvatar.saved', 'manager.userAvatar.removed', 'manager.userAvatar.current', 'manager.userAvatar.none', 'manager.userAvatar.upload', 'manager.userAvatar.replace']) used.add(key);
  for (const key of used) assert.ok(keys.includes(key), key);
  for (const key of Object.values(USER_AVATAR_ERRORS)) assert.ok(keys.includes(key), key);
  for (const [language, catalogue] of Object.entries(catalogues)) {
    assert.deepEqual(Object.keys(catalogue).filter(key => key.startsWith('manager.userAvatar.')).sort(), keys, language);
    for (const key of keys) assert.deepEqual(catalogue[key].match(/\{\w+\}/g) || [], catalogues.es[key].match(/\{\w+\}/g) || [], `${language} ${key}`);
  }
});

test('the photo is part of the account sheet, admits the web formats and has its own body limit', () => {
  assert.match(read('client/src/pages/UserProfileDialog.jsx'), /<UserAvatarSection profile=\{profile\} onConflict=\{reload\} onChanged=/);
  assert.match(read('client/src/pages/UserAvatarSection.jsx'), /USER_AVATAR_ACCEPT = 'image\/png,image\/jpeg,image\/webp,image\/gif,image\/bmp,image\/avif'/);
  const index = read('server/index.js'), photoLimit = "app.use('/api/administration/users/:id/avatar', express.json({limit:'3mb'}));";
  assert.ok(index.includes(photoLimit) && index.indexOf(photoLimit) < index.indexOf("app.use(express.json({ limit: '1mb' }));"));
  assert.match(read('server/routes/administration.js'), /administrationRouter\.use\('\/administration',requireAuth,requireAdmin\);/);
});
