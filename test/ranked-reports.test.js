import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctp-ranked-reports-'));
process.env.DATA_DIR = temp; process.env.DB_PATH = path.join(temp, 'workspace.db');
process.env.CTP_OPERATIONS_URL = ''; process.env.CTP_OPERATIONS_TOKEN = '';
const { createOperationsTransport } = await import('../server/integration.js');
const { RANKED_REPORTS_ERRORS, RANKED_REPORT_REASONS, rankedReportsQuery, rankedReportsResponse } = await import('../server/ranked-reports-contract.js');
const { createRankedReportsReader } = await import('../server/ranked-reports-client.js');
const { db } = await import('../server/db.js');
after(() => { db.close(); fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }); });

const ID = n => `a4630000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const account = (n, closed = false) => ({ id: ID(n), username: `Player_${n}`, closed });
const report = (n, reported, reporter, extra = {}) => ({ id: ID(900 + n), created_at: `2026-11-2${n % 9}T10:00:00Z`, lobby_id: ID(800 + n), reason: 'cheating',
  details: null, reporter: account(reporter), reported: account(reported), ...extra });
const list = (extra = {}) => ({ schema_version: 1, operation: 'list', observed_at: '2026-11-29T12:00:00Z', viewer: { can_view_linked: true },
  filters: { reason: null, days: 30, user_id: null }, offset: 0, limit: 25, total: 2, has_more: false,
  items: [report(2, 10, 12), report(1, 10, 11, { details: 'Synthetic aimbot suspicion', reason: 'toxicity' })],
  top: [{ user: account(10), reports: 2, reporters: 2, last_at: '2026-11-22T10:00:00Z' }], ...extra });
const linked = { available: true, total: 1, accounts: [{ user: account(20, true), relation: 'deleted', deleted_at: '2026-11-28T09:00:00Z', reports: 1, last_at: '2026-11-21T10:00:00Z' }],
  items: [report(1, 20, 11)] };
const player = (extra = {}) => ({ schema_version: 1, operation: 'player', observed_at: '2026-11-29T12:00:00Z', viewer: { can_view_linked: true }, user: account(10),
  received: { total: 2, last_30_days: 2, reporters: 2, matches: 2, first_at: '2026-11-21T10:00:00Z', last_at: '2026-11-22T10:00:00Z', by_reason: { cheating: 1, toxicity: 1 },
    offset: 0, limit: 25, has_more: false, items: [report(2, 10, 12), report(1, 10, 11, { reason: 'toxicity' })] },
  made: { total: 1, last_30_days: 1, offset: 0, limit: 25, has_more: false, items: [report(3, 12, 10, { reason: 'afk' })] },
  linked, ...extra });

test('report queries admit only the two documented operations', () => {
  assert.deepEqual(rankedReportsQuery({ operation: 'list', days: 30 }), { operation: 'list', limit: 25, offset: 0, days: 30 });
  assert.deepEqual(rankedReportsQuery({ operation: 'player', user_id: ID(10).toUpperCase(), received_offset: 25 }),
    { operation: 'player', limit: 25, received_offset: 25, made_offset: 0, user_id: ID(10) });
  assert.deepEqual(RANKED_REPORT_REASONS, ['cheating', 'toxicity', 'griefing', 'afk', 'banned_loadout', 'exploit', 'account', 'other']);
  for (const raw of [null, {}, { operation: 'search' }, { operation: 'list', days: 0 }, { operation: 'list', days: 367 }, { operation: 'list', reason: 'spam' },
    { operation: 'list', limit: 51 }, { operation: 'list', offset: -1 }, { operation: 'list', user_id: 'x' }, { operation: 'player' },
    { operation: 'player', user_id: ID(1), offset: 0 }, { operation: 'list', extra: true }])
    assert.throws(() => rankedReportsQuery(raw), error => error.status === 400, JSON.stringify(raw));
});

test('the history reply is projected and checked against the query', () => {
  const query = { operation: 'list', days: 30 };
  const result = rankedReportsResponse(list(), query);
  assert.equal(result.total, 2); assert.equal(result.items[1].details, 'Synthetic aimbot suspicion'); assert.equal(result.top[0].reports, 2);
  assert.deepEqual(Object.keys(result.items[0]).sort(), ['created_at', 'details', 'id', 'lobby_id', 'reason', 'reported', 'reporter']);
  assert.deepEqual(rankedReportsResponse({ ...list(), extra: 'ignored', items: list().items.map(row => ({ ...row, email: 'x@example.invalid' })) }, query).items[0].email, undefined);
  for (const value of [{ ...list(), schema_version: 2 }, { ...list(), total: 3 }, { ...list(), has_more: true }, { ...list(), filters: { reason: null, days: 7, user_id: null } },
    { ...list(), items: [{ ...report(1, 10, 11), reason: 'spam' }, report(2, 10, 12)] }, { ...list(), top: [{ user: account(10), reports: 1, reporters: 2, last_at: '2026-11-22T10:00:00Z' }] },
    { ...list(), operation: 'player' }])
    assert.throws(() => rankedReportsResponse(value, query), error => error.status === 502);
  // A player filter only returns that player's reports and no ranking.
  const filtered = { operation: 'list', days: 30, user_id: ID(10) };
  assert.equal(rankedReportsResponse(list({ filters: { reason: null, days: 30, user_id: ID(10) }, top: [] }), filtered).items.length, 2);
  assert.throws(() => rankedReportsResponse(list({ filters: { reason: null, days: 30, user_id: ID(10) } }), filtered), error => error.status === 502);
});

test('one account: received, made and the same-Activision-ID accounts', () => {
  const query = { operation: 'player', user_id: ID(10) };
  const result = rankedReportsResponse(player(), query);
  assert.deepEqual(result.received.by_reason, { cheating: 1, toxicity: 1 });
  assert.equal(result.made.items[0].reporter.id, ID(10));
  assert.equal(result.linked.accounts[0].relation, 'deleted'); assert.equal(result.linked.items[0].reported.id, ID(20));
  const hidden = rankedReportsResponse(player({ viewer: { can_view_linked: false }, linked: { available: false, total: null, accounts: [], items: [] } }), query);
  assert.deepEqual(hidden.linked, { available: false, accounts: [], total: null, items: [] });
  for (const value of [player({ user: account(11) }), player({ viewer: { can_view_linked: false } }),
    player({ received: { ...player().received, by_reason: { cheating: 2, toxicity: 1 } } }),
    player({ received: { ...player().received, items: [report(2, 11, 12), report(1, 10, 11)] } }),
    player({ made: { ...player().made, items: [report(3, 12, 11)] } }),
    player({ linked: { ...linked, accounts: [{ ...linked.accounts[0], user: account(10) }] } }),
    player({ linked: { ...linked, accounts: [{ ...linked.accounts[0], relation: 'current' }] } }),
    player({ linked: { ...linked, items: [report(1, 21, 11)] } }),
    player({ linked: { available: false, total: null, accounts: linked.accounts, items: [] }, viewer: { can_view_linked: false } })])
    assert.throws(() => rankedReportsResponse(value, query), error => error.status === 502);
});

test('the reader keeps Ranked staff only and asks CTP with the operator identity', async () => {
  const calls = [];
  const read = createRankedReportsReader({ request: async body => { calls.push(body); return list(); }, actorFor: async user => `ctp:${user.id}` });
  await assert.rejects(() => read({ id: 'u1', is_admin: false, ctp_role: 'player' }, { operation: 'list', days: 30 }), error => error.status === 403);
  assert.equal(calls.length, 0);
  const result = await read({ id: 'u1', is_admin: true, ctp_role: 'admin' }, { operation: 'list', days: 30 });
  assert.equal(result.total, 2);
  assert.deepEqual(calls, [{ action: 'ranked_reports', actor_id: 'ctp:u1', query: { operation: 'list', limit: 25, offset: 0, days: 30 } }]);
});

test('the transport keeps exact reader codes for reports and nothing else', async () => {
  const config = { configured: true, url: 'https://example.invalid/functions/v1/manager-operations', token: 'fixture-transport-token-only-over-32-characters',
    signingSecret: 'fixture-independent-signature-only-over-32-characters' };
  const body = { action: 'ranked_reports', actor_id: 'referee.dev', query: { operation: 'player', limit: 25, received_offset: 0, made_offset: 0, user_id: ID(10) } };
  const response = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  for (const [status, code] of [[404, 'ranked_reports_not_found'], [400, 'ranked_reports_invalid']]) {
    const read = createOperationsTransport(config, async () => response(status, { ok: false, code, error: 'private upstream SQL' }));
    await assert.rejects(() => read(body), error => error.status === status && error.message === RANKED_REPORTS_ERRORS[code] && error.remoteRejected === true);
  }
  // Another reader's code, or an unknown action reply, keeps the generic fallback.
  for (const value of [{ ok: false, code: 'player_workspace_not_found' }, { ok: false, code: 'unsupported_action' }]) {
    const read = createOperationsTransport(config, async () => response(404, value));
    await assert.rejects(() => read(body), error => error.status === 422 && !/private|SQL/.test(error.message));
  }
});
