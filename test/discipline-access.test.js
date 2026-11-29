import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ctp-discipline-access-'));
Object.assign(process.env, { DATA_DIR: directory, DB_PATH: path.join(directory, 'manager.sqlite'), CTP_OPERATIONS_URL: '', CTP_OPERATIONS_TOKEN: '', PUBLIC_ORIGIN: '' });
const contract = await import('../server/discipline-contract.js');
const { integrationConfig, createOperationsTransport, getDisciplineAccess, writeDisciplineAccess } = await import('../server/integration.js');
const { db } = await import('../server/db.js');
after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); });

const now = Date.parse('2026-11-29T12:00:00Z');
const user = randomUUID(), request = randomUUID(), origin = randomUUID();
const ban = { request_id: request, ends_at: '2027-11-29T00:00:00.000Z', reason: 'Evasión de sanción con cuentas nuevas.' };

test('el bloqueo de acceso se valida antes de llegar a CTP', () => {
  assert.deepEqual(contract.disciplineAccessQuery(user), { action: 'access_status', user_id: user });
  assert.deepEqual(contract.disciplineAccessBanPayload(user, ban, now), { action: 'access_ban', request_id: request, user_id: user,
    ends_at: '2027-11-29T00:00:00.000Z', reason: 'Evasión de sanción con cuentas nuevas.' });
  assert.deepEqual(contract.disciplineAccessUnbanPayload(user, { request_id: request, reason: '  Recurso aceptado por el staff.  ' }),
    { action: 'access_unban', request_id: request, user_id: user, reason: 'Recurso aceptado por el staff.' });
  for (const [body, message] of [[{ ...ban, ends_at: new Date(now + 30_000).toISOString() }, /futuro/], [{ ...ban, ends_at: '2037-12-31T00:00:00Z' }, /10 años/],
    [{ ...ban, ends_at: 'mañana' }, /futuro/], [{ ...ban, reason: 'corto' }, /entre 12 y 500/], [{ ...ban, reason: 'x'.repeat(501) }, /entre 12 y 500/],
    [{ ...ban, scopes: ['ranked'] }, /no es válida/], [{ ...ban, request_id: 'nope' }, /no es válida/]])
    assert.throws(() => contract.disciplineAccessBanPayload(user, body, now), error => error.status === 400 && message.test(error.message), JSON.stringify(body));
  assert.throws(() => contract.disciplineAccessQuery('nope'), { status: 400 });
  assert.throws(() => contract.disciplineAccessUnbanPayload(user, { request_id: request, reason: 'Recurso aceptado.', ends_at: ban.ends_at }), { status: 400 });
});

test('las respuestas de acceso se reducen a lo que muestra Manager', () => {
  const status = { schema_version: 1, user_id: user, deleted: false, staff: false, banned_until: '2027-11-29T00:11:31.024+00:00',
    inherited: [{ source: 'login_ban', from_user_id: origin, sanction_id: null, banned_until: '2027-11-29T00:11:31.024+00:00', created_at: '2026-11-29T00:20:00+00:00' }],
    passed_on: [], private: 'never shown' };
  assert.deepEqual(contract.disciplineAccessResponse(status, user), { user_id: user, deleted: false, staff: false, banned_until: status.banned_until,
    inherited: [{ source: 'login_ban', user_id: origin, sanction_id: null, banned_until: status.banned_until, created_at: '2026-11-29T00:20:00+00:00' }], passed_on: [] });
  for (const value of [{ ...status, user_id: origin }, { ...status, schema_version: 2 }, { ...status, banned_until: 'later' },
    { ...status, inherited: [{ ...status.inherited[0], source: 'ip' }] }, { ...status, passed_on: [{ source: 'sanction', to_user_id: 'nope', created_at: status.inherited[0].created_at }] }])
    assert.throws(() => contract.disciplineAccessResponse(value, user), { status: 502 });
  const payload = contract.disciplineAccessBanPayload(user, ban, now);
  const applied = { schema_version: 1, request_id: request, action: 'access_ban', user_id: user, banned_until: ban.ends_at, applied_at: '2026-11-29T12:00:01Z' };
  assert.deepEqual(contract.disciplineAccessWriteResponse(applied, payload), { user_id: user, banned_until: ban.ends_at, applied_at: applied.applied_at, replayed: false });
  assert.equal(contract.disciplineAccessWriteResponse({ ...applied, replayed: true }, payload).replayed, true);
  for (const value of [{ ...applied, request_id: randomUUID() }, { ...applied, action: 'access_unban' }, { ...applied, banned_until: null }, { ...applied, user_id: origin }])
    assert.throws(() => contract.disciplineAccessWriteResponse(value, payload), { status: 502 });
});

test('los errores de CTP del bloqueo de acceso usan su propio texto', async () => {
  const config = integrationConfig({ CTP_OPERATIONS_URL: 'https://example.test/bridge', CTP_OPERATIONS_TOKEN: 'ctp-test-secret-is-only-on-server-0123456789', CTP_SIGNING_SECRET: 'ctp-independent-signing-test-secret-0123456789' });
  const invoke = (body, payload, status = 422) => createOperationsTransport(config, async () => Response.json(payload, { status }))(body);
  const unban = { action: 'admin_service', service: 'discipline', payload: { action: 'access_unban' } };
  await assert.rejects(invoke(unban, { code: 'invalid_request', discipline_error: 'discipline_not_active' }), error => error.status === 422 && error.message === contract.ACCESS_ERRORS.discipline_not_active);
  await assert.rejects(invoke({ ...unban, payload: { action: 'access_ban' } }, { code: 'invalid_request', discipline_error: 'discipline_staff' }),
    error => error.message.includes('bloquear el acceso'));
  // Other discipline actions keep their wording.
  await assert.rejects(invoke({ ...unban, payload: { action: 'lift' } }, { code: 'invalid_request', discipline_error: 'discipline_not_active' }),
    error => error.message === contract.DISCIPLINE_ERRORS.discipline_not_active);
  await assert.rejects(invoke(unban, { code: 'conflict', discipline_error: 'discipline_request_conflict' }, 409), error => error.status === 409);
});

test('el bloqueo de acceso comprueba permisos antes de llamar a CTP', async () => {
  const editorial = { id: 9, is_admin: false, sections: ['calendario'] };
  await assert.rejects(getDisciplineAccess(editorial, user), { status: 403 });
  await assert.rejects(writeDisciplineAccess(editorial, 'access_ban', user, ban), { status: 403 });
  const referee = { id: 9, is_admin: false, sections: ['arbitraje'] };
  await assert.rejects(writeDisciplineAccess(referee, 'access_ban', user, ban), { status: 403 }); // writes disabled in this test process
  const routes = fs.readFileSync('server/routes/integration.js', 'utf8');
  assert.match(routes, /get\('\/operations\/discipline\/users\/:id\/access',requireAuth,allow\('arbitraje'\)/);
  assert.match(routes, /\[\['ban','access_ban'\],\['unban','access_unban'\]\]\)integrationRouter\.post\(`\/operations\/discipline\/users\/:id\/access\/\$\{path\}`,requireAuth,allow\('arbitraje'\)/);
});
