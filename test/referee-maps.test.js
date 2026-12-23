import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ctpAuthConfig, createCtpAuthClient } from '../server/ctp-auth.js';
import { mapChoices, matchStage, nextSlot, officialResultPath, phaseLabel, scoreProblem, series, suggestedResult } from '../client/src/pages/refereeMapsModel.js';

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'referee-maps-'));
Object.assign(process.env, { DATA_DIR: temporary, DB_PATH: path.join(temporary, 'qa.sqlite'), CTP_AUTH_MODE: 'local' });
const { mapResultPayload } = await import('../server/routes/referee-maps.js');

const id = '10000000-0000-4000-8000-000000000001', rev = 'd41d8cd98f00b204e9800998ecf8427e';
const anonymous = `e30.${Buffer.from(JSON.stringify({ role: 'anon', exp: 4102444800 })).toString('base64url')}.fixture`;
const config = ctpAuthConfig({ CTP_AUTH_MODE: 'ctp', CTP_AUTH_URL: 'https://pre.playctp.com', CTP_WEB_ORIGIN: 'https://pre.playctp.com',
  CTP_OPERATIONS_URL: 'https://pre.playctp.com/functions/v1/manager-operations', CTP_AUTH_ANON_KEY: anonymous, CTP_AUTH_TOKEN_KEY: crypto.randomBytes(32).toString('base64url') });
const now = Date.parse('2026-12-23T18:00:00Z');
const match = (patch = {}) => ({ id, tournamentId: id, gameId: 'g', phase: 'eliminacion', round: 1, rounds: 3, bestOf: 3, resultStatus: 'none', scheduledAt: null, maps: [],
  slots: [{ n: 1, mode: 'Hardpoint', map: 'Lotus' }, { n: 2, mode: 'Search & Destroy', map: null }, { n: 3, mode: 'Hijack', map: null }], ...patch });

test('the browser body becomes the exact CTP parameters and nothing else gets through', () => {
  assert.deepEqual(mapResultPayload({ matchId: id, map: 1, rev, scoreA: 250, scoreB: 188, mapName: 'Lotus', actor: 'other' }),
    { p_match_id: id, p_map: 1, p_rev: rev, p_score_a: 250, p_score_b: 188, p_map_name: 'Lotus' });
  assert.deepEqual(mapResultPayload({ matchId: id, map: 2, rev }), { p_match_id: id, p_map: 2, p_rev: rev, p_score_a: null, p_score_b: null, p_map_name: null });
  for (const bad of [undefined, {}, { matchId: 'x', map: 1, rev }, { matchId: id, map: 0, rev }, { matchId: id, map: 1.5, rev }, { matchId: id, map: 1 },
    { matchId: id, map: 1, rev, scoreA: 6 }, { matchId: id, map: 1, rev, scoreA: 6, scoreB: 6 }, { matchId: id, map: 1, rev, scoreA: -1, scoreB: 6 },
    { matchId: id, map: 1, rev, scoreA: '6', scoreB: 2 }, { matchId: id, map: 1, rev, scoreA: 6, scoreB: 2, mapName: '' }]) assert.throws(() => mapResultPayload(bad), { status: 400 });
});

test('CTP is called with the referee own session and its errors stay specific and bounded', async () => {
  let reply; const calls = [];
  const client = createCtpAuthClient(config, async (url, init) => { calls.push({ url, init }); return reply(); });
  const session = { accessToken: 'synthetic' }, call = action => client.refereeMaps(session, action, { p_map: 1 });
  reply = () => Response.json({ now: 'x', matches: [], pools: {} });
  assert.deepEqual((await call('referee_map_results_board')).matches, []);
  assert.equal(new URL(calls[0].url).pathname, '/rest/v1/rpc/referee_map_results_board');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer synthetic'); assert.equal(calls[0].init.redirect, 'error');
  await assert.rejects(client.refereeMaps(session, 'admin_anything'), { status: 400 });
  for (const [status, message, expected, code] of [[403, 'maps.staff', 403, 'maps.staff'], [400, 'maps.changed', 409, 'maps.changed'], [400, 'maps.ownMatch', 403, 'maps.ownMatch'],
    [400, 'maps.score', 400, 'maps.score'], [400, 'maps.decided', 409, 'maps.decided'], [404, 'x', 501, 'not_installed'], [500, 'secret detail', 503, 'ctp_unavailable']]) {
    reply = () => Response.json({ message }, { status });
    await assert.rejects(call('referee_map_result_save'), { status: expected, message: code });
  }
  reply = () => Response.json({ unexpected: true });
  await assert.rejects(call('referee_map_results_board'), { status: 503 });
});

test('matches are sorted by what the referee has to do now', () => {
  const won = (n, a, b) => ({ n, a, b });
  assert.equal(matchStage(match({ scheduledAt: new Date(now + 60_000).toISOString() }), now), 'later');
  assert.equal(matchStage(match({ scheduledAt: new Date(now).toISOString() }), now), 'playing');
  assert.equal(matchStage(match({ maps: [won(1, 250, 188)] }), now), 'playing');
  const over = match({ maps: [won(1, 250, 188), won(2, 6, 3)] });
  assert.equal(matchStage(over, now), 'closing'); assert.deepEqual(series(over), { a: 2, b: 0, decided: true });
  assert.equal(nextSlot(over), null); assert.equal(officialResultPath(over), `/operaciones/torneos/${id}/partidos/${id}?resultado=2-0`);
  assert.equal(matchStage(match({ resultStatus: 'disputed' }), now), 'closing');
  assert.equal(matchStage(match({ scheduledAt: new Date(now - 7 * 3600_000).toISOString() }), now), 'old', 'a forgotten match does not push down the ones being played');
  assert.equal(nextSlot(match({ maps: [won(1, 250, 188)] })).mode, 'Search & Destroy');
  assert.deepEqual([1, 2, 3].map(round => phaseLabel(match({ round }))), ['Cuartos', 'Semifinal', 'Final']);
  assert.equal(phaseLabel(match({ phase: 'grupos', group: 'A', round: 2 })), 'Grupo A · Jornada 2');
});

test('scores follow each mode, picks fix the map and a link can only suggest a possible result', () => {
  for (const [mode, a, b, ok] of [['Hardpoint', '250', '188', true], ['Hardpoint', '251', '188', false], ['Hardpoint', '120', '90', true], ['Search & Destroy', '6', '5', true],
    ['Search & Destroy', '5', '3', false], ['Search & Destroy', '6', '6', false], ['Hijack', '183', '90', true], ['Hijack', '', '90', false]]) assert.equal(!scoreProblem(mode, a, b), ok, `${mode} ${a}-${b}`);
  const board = { pools: { g: { 'Search & Destroy': ['Coal', 'Sentry'], Hardpoint: ['Lotus'] } } }, slots = match().slots;
  assert.deepEqual(mapChoices(board, match(), slots[0]), []); assert.deepEqual(mapChoices(board, match(), slots[1]), ['Coal', 'Sentry']); assert.deepEqual(mapChoices(board, match(), slots[2]), []);
  assert.deepEqual(suggestedResult('1-2', 3), [1, 2]);
  for (const bad of [null, '', '2-2', '3-0', '1-1', '2-1x', '-1-2']) assert.equal(suggestedResult(bad, 3), null);
});
