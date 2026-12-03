import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

// The entire bridge is a fixture: no real CTP account, object or remote service is used.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctp-avatar-route-'));
const origin = 'https://pre.manager.playctp.com';
const admin = '10000000-0000-4000-8000-000000000021';
const referee = '10000000-0000-4000-8000-000000000022';
const player = '10000000-0000-4000-8000-000000000023';
const publicUrl = name => `https://pre.playctp.com/storage/v1/object/public/avatars/${player}/${name}`;
Object.assign(process.env, { DATA_DIR:temp, DB_PATH:path.join(temp,'avatar.db'), PUBLIC_ORIGIN:origin,
  CTP_AUTH_MODE:'ctp', CTP_AUTH_URL:'https://pre.playctp.com', CTP_WEB_ORIGIN:'https://pre.playctp.com',
  CTP_AUTH_TOKEN_KEY:crypto.randomBytes(32).toString('base64url'),
  CTP_AUTH_ANON_KEY:`e30.${Buffer.from('{"role":"anon","exp":4102444800}').toString('base64url')}.fixture`,
  CTP_OPERATIONS_URL:'https://pre.playctp.com/functions/v1/manager-operations',
  CTP_OPERATIONS_TOKEN:'avatar-route-fixture-transport-0123456789',
  CTP_SIGNING_SECRET:'avatar-route-independent-signature-0123456789', CTP_ENABLE_WRITES:'true', CTP_SYNC_SECONDS:'0' });
const originalFetch = globalThis.fetch, sessions = new Map(), observed = [];
let account = { id:player, username:'Jugador',email:'fixture@example.invalid',email_confirmed:true,gamertag:'Jugador',activision_id:null,
  platform:'PC',discord:null,twitter:null,bio:null,birthdate:null,role:'player',avatar:'🎮',created_at:'2026-10-01T00:00:00Z',manager_version:3 };
let failure = null;
globalThis.fetch = async (url,init) => {
  const body = JSON.parse(init.body);
  if (url.includes('grant_type=password')) {
    const id = body.email.startsWith('admin') ? admin : referee, token = crypto.randomUUID(); sessions.set(token,id);
    return Response.json({user:{id},access_token:token,refresh_token:`fixture:${id}`,expires_in:3600});
  }
  if (url.endsWith('/manager-operations')) {
    observed.push(body);
    assert.equal(body.action,'admin_service'); assert.equal(body.service,'users'); assert.equal(body.actor_id,`ctp:${admin}`);
    if (failure) return Response.json(failure.body,{status:failure.status});
    const { action, expected_version, request_id } = body.payload;
    assert.ok(['avatar_set','avatar_remove'].includes(action));
    if (expected_version !== account.manager_version) return Response.json({ok:false,code:'conflict',profile_error:'user_profile_conflict'},{status:409});
    const avatar = action === 'avatar_set' ? publicUrl(`manager_${request_id}.webp`) : '🎮';
    const changed = avatar === account.avatar ? [] : ['avatar'];
    account = { ...account, avatar, manager_version: account.manager_version + changed.length };
    return Response.json({ok:true,data:{...account,changed,storage_cleaned:true}});
  }
  const id = sessions.get(init.headers.Authorization?.replace('Bearer ',''));
  if (!id) return Response.json({},{status:403});
  return Response.json({ctp_user_id:id,username:'Fixture',role:id===admin?'admin':'referee',actor_id:`ctp:${id}`,scopes:['ranked.read']});
};
const auth = await import('../server/auth.js');
const { db } = await import('../server/db.js');
const { requestBoundary } = await import('../server/config.js');
const { administrationRouter } = await import('../server/routes/administration.js');
const app = express();
app.use((req,res,next)=>{const error=requestBoundary(req);return error?res.status(403).json({error}):next();});
// Same body limits as server/index.js: only the photo route admits a 2 MiB WebP in base64.
app.use('/api/administration/users/:id/avatar', express.json({limit:'3mb'}));
app.use(express.json({limit:'1mb'})); app.use('/api',administrationRouter);
app.use((error,req,res,next)=>res.status(error.status||500).json({error:error.status?error.message:'Error interno.'}));
const server = http.createServer(app); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
after(async()=>{await new Promise(resolve=>server.close(resolve));globalThis.fetch=originalFetch;db.close();fs.rmSync(temp,{recursive:true,force:true,maxRetries:5});});
async function signIn(email) {
  let cookie; await auth.loginCtp(email,'fixture-password',{cookie(name,value){cookie=`${name}=${value}`;}}); return cookie;
}
function api(method,route,body,cookie='') {
  return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:`/api${route}`,method,
    headers:{Host:'pre.manager.playctp.com',Origin:origin,'Sec-Fetch-Site':'same-origin',Cookie:cookie,'Content-Type':'application/json'}},res=>{
    let text='';res.on('data',part=>text+=part);res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(text)}));});
    req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));});
}
// RIFF/WEBP with a VP8X header, an ANIM chunk when animated and optional padding.
function webp(width, height, { animated = false, padding = 0 } = {}) {
  const chunks = [Buffer.from('VP8X'), Buffer.from([10,0,0,0, animated ? 2 : 0,0,0,0]), Buffer.alloc(6)];
  chunks[2].writeUIntLE(width-1,0,3); chunks[2].writeUIntLE(height-1,3,3);
  if (animated) chunks.push(Buffer.from('ANIM'), Buffer.from([6,0,0,0]), Buffer.alloc(6));
  if (padding) { const size = Buffer.alloc(4); size.writeUInt32LE(padding); chunks.push(Buffer.from('JUNK'), size, Buffer.alloc(padding + padding % 2)); }
  const body = Buffer.concat([Buffer.from('WEBP'), ...chunks]), head = Buffer.alloc(8);
  head.write('RIFF'); head.writeUInt32LE(body.length,4);
  return Buffer.concat([head, body]);
}
const upload = (bytes, extra = {}) => ({ expected_version: account.manager_version, request_id: crypto.randomUUID(),
  content_type: 'image/webp', base64: Buffer.from(bytes).toString('base64'), ...extra });
const audits = () => db.prepare("SELECT action,details FROM operation_audit WHERE resource_type='administration' AND resource_id=? ORDER BY id").all(player)
  .map(row => ({ action: row.action, ...JSON.parse(row.details) }));

test('an administrator uploads, replaces and removes the photo; CTP and the Manager both keep a receipt', async () => {
  const cookie = await signIn('admin@example.invalid'), route = `/administration/users/${player}/avatar`;
  // A photo near the 2 MiB limit needs the larger body limit of this route only.
  const large = webp(1200, 1600, { padding: 1_500_000 }), first = upload(large);
  const reply = await api('POST', route, first, cookie);
  assert.equal(reply.status, 200);
  assert.deepEqual(observed.at(-1).payload, { action: 'avatar_set', user_id: player, expected_version: 3, request_id: first.request_id,
    content_type: 'image/webp', base64: first.base64 });
  assert.equal(reply.data.avatar, publicUrl(`manager_${first.request_id}.webp`));
  assert.equal(reply.data.manager_version, 4); assert.deepEqual(reply.data.changed, ['avatar']);
  assert.equal('storage_cleaned' in reply.data, false); assert.equal('previous_path' in reply.data, false);
  const second = upload(webp(40, 20));
  assert.equal((await api('POST', route, second, cookie)).status, 200);
  const removed = await api('POST', `${route}/remove`, { expected_version: account.manager_version, request_id: crypto.randomUUID() }, cookie);
  assert.equal(removed.status, 200); assert.equal(removed.data.avatar, '🎮');
  assert.equal(observed.at(-1).payload.action, 'avatar_remove');
  assert.deepEqual(Object.keys(observed.at(-1).payload).sort(), ['action','expected_version','request_id','user_id']);
  // Removing again changes nothing in CTP, so the Manager records nothing either.
  const again = await api('POST', `${route}/remove`, { expected_version: account.manager_version, request_id: crypto.randomUUID() }, cookie);
  assert.equal(again.status, 200); assert.deepEqual(again.data.changed, []);
  assert.deepEqual(audits().map(({ action, operation }) => [action, operation]),
    [['admin.user.avatar','replace'],['admin.user.avatar','replace'],['admin.user.avatar','remove']]);
  assert.equal(audits()[0].request_id, first.request_id);
});

test('nothing reaches CTP for non-administrators, disabled requests or images outside the web limits', async () => {
  const adminCookie = await signIn('admin@example.invalid'), refereeCookie = await signIn('referee@example.invalid');
  const route = `/administration/users/${player}/avatar`, count = observed.length;
  const denied = await api('POST', route, upload(webp(40, 20)), refereeCookie);
  assert.equal(denied.status, 403);
  assert.equal((await api('POST', `${route}/remove`, { expected_version: 1, request_id: crypto.randomUUID() }, refereeCookie)).status, 403);
  assert.equal((await api('POST', route, upload(webp(40, 20)))).status, 401);
  const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10,0,0,0,13]), Buffer.from('IHDR'), Buffer.alloc(17)]);
  for (const body of [upload(webp(1201, 10)), upload(webp(10, 1601)), upload(webp(40, 20, { animated: true })), upload(png),
    upload(webp(40, 20), { content_type: 'image/png' }), upload(Buffer.concat([webp(40, 20), Buffer.from([0])])),
    upload(webp(40, 20), { base64: Buffer.from(webp(40, 20)).toString('base64').replace(/=*$/, '') + '=' }),
    upload(webp(1200, 1600, { padding: 2 * 1024 * 1024 }))]) {
    const reply = await api('POST', route, body, adminCookie);
    assert.ok([400, 413].includes(reply.status), JSON.stringify(reply));
    if (reply.status === 400) assert.equal(reply.data.error, 'manager.userAvatar.error.image');
  }
  for (const body of [upload(webp(40, 20), { url: 'https://example.invalid/x.webp' }), upload(webp(40, 20), { request_id: 'nope' }),
    upload(webp(40, 20), { expected_version: 0 }), { expected_version: 3, request_id: crypto.randomUUID() }]) {
    const reply = await api('POST', route, body, adminCookie);
    assert.equal(reply.status, 400); assert.equal(reply.data.error, 'manager.userAvatar.error.reopen');
  }
  assert.equal((await api('POST', '/administration/users/nope/avatar', upload(webp(40, 20)), adminCookie)).data.error, 'manager.userAvatar.error.invalid');
  assert.equal(observed.length, count);
});

test('CTP refusals become translated photo errors and never relay CTP text', async () => {
  const cookie = await signIn('admin@example.invalid'), route = `/administration/users/${player}/avatar`;
  const stale = await api('POST', route, upload(webp(40, 20), { expected_version: 1 }), cookie);
  assert.equal(stale.status, 409); assert.equal(stale.data.error, 'manager.userAvatar.error.conflict');
  for (const [profile_error, key] of [['user_profile_avatar_invalid','image'],['user_profile_avatar_missing','image'],
    ['user_profile_account_closed','closed'],['user_profile_not_found','notFound']]) {
    failure = { status: 422, body: { ok: false, code: 'invalid_request', profile_error } };
    const reply = await api('POST', route, upload(webp(40, 20)), cookie);
    assert.equal(reply.status, 422); assert.equal(reply.data.error, `manager.userAvatar.error.${key}`);
  }
  failure = { status: 422, body: { ok: false, profile_error: 'user_profile_username_taken', message: 'PRIVATE SQL' } };
  const unknown = await api('POST', route, upload(webp(40, 20)), cookie);
  assert.equal(unknown.status, 422); assert.doesNotMatch(JSON.stringify(unknown.data), /PRIVATE|username/);
  failure = { status: 503, body: { ok: false, code: 'unavailable', message: 'PRIVATE' } };
  const down = await api('POST', `${route}/remove`, { expected_version: account.manager_version, request_id: crypto.randomUUID() }, cookie);
  assert.equal(down.status, 502); assert.doesNotMatch(JSON.stringify(down.data), /PRIVATE/);
  failure = null;
});
