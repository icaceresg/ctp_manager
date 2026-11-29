import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter as Router } from 'react-router-dom';
import { createServer } from 'vite';

let vite, History, Player, model;
before(async () => {
  // Render real JSX against synthetic props; no API or shared DEV requests.
  vite = await createServer({ server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom', logLevel: 'error' });
  ({ RankedReportsView: History } = await vite.ssrLoadModule('/src/pages/RankedReportsPage.jsx'));
  ({ PlayerReportsView: Player } = await vite.ssrLoadModule('/src/pages/PlayerReports.jsx'));
  model = await vite.ssrLoadModule('/src/pages/rankedReportsModel.js');
});
after(async () => { await vite?.close(); });

const ID = n => `a4630000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const account = (n, closed = false) => ({ id: ID(n), username: `Player_${n}`, closed });
const report = (n, reported, reporter, extra = {}) => ({ id: ID(900 + n), created_at: '2026-11-28T10:00:00Z', lobby_id: ID(800 + n), reason: 'cheating',
  details: null, reporter: account(reporter), reported: account(reported), ...extra });
const noop = () => assert.fail('SSR must not change filters or pages');
const routed = (Component, props) => renderToStaticMarkup(createElement(Router, null, createElement(Component, props)));
const history = (data, filters = {}) => routed(History, { data, filters: { reason: '', days: 30, userId: null, offset: 0, ...filters }, busy: false,
  onFilter: noop, onPage: noop, returnTo: '/ranked/reportes' });

test('the history lists reports newest first with match links, and the most reported players', () => {
  const html = history({ total: 30, offset: 0, limit: 25, has_more: true,
    items: [report(2, 10, 12, { details: 'Synthetic wallhack https://youtu.be/abcdefghijk' }), report(1, 15, 11, { reason: 'afk', reported: account(15, true) })],
    top: [{ user: account(10), reports: 3, reporters: 3, last_at: '2026-11-28T10:00:00Z' }] });
  assert.match(html, /Más reportados/); assert.match(html, /Historial/); assert.match(html, /30 en total/);
  assert.match(html, /Trampas o hacks/); assert.match(html, /Abandono o AFK/); assert.match(html, /Cuenta cerrada/);
  assert.match(html, new RegExp(`href="/ranked/partidas/${ID(802)}"`));
  assert.match(html, new RegExp(`href="/jugadores/${ID(10)}\\?returnTo=%2Franked%2Freportes"`));
  assert.match(html, /Ver prueba · youtu\.be/);
  assert.match(html, /1–25 de 30/); assert.match(html, /Más antiguos/);
});

test('a player filter hides the ranking and names the player', () => {
  const html = history({ total: 1, offset: 0, limit: 25, has_more: false, items: [report(1, 10, 11)], top: [] }, { userId: ID(10), days: null });
  assert.match(html, /Solo los reportes recibidos por Player_10/); assert.match(html, /Ver todos/);
  assert.doesNotMatch(html, /Más reportados/); assert.match(html, /Todo el historial/);
  const empty = history({ total: 0, offset: 0, limit: 25, has_more: false, items: [], top: [] });
  assert.match(empty, /No hay reportes con estos filtros/); assert.match(empty, /Nadie ha recibido reportes/);
});

test('the player tab shows totals, reasons, the same-ID accounts and what the player reported', () => {
  const data = { user: account(10), viewer: { can_view_linked: true },
    received: { total: 3, last_30_days: 2, reporters: 3, matches: 2, first_at: '2026-11-01T10:00:00Z', last_at: '2026-11-28T10:00:00Z', by_reason: { toxicity: 1, cheating: 2 },
      offset: 0, limit: 25, has_more: false, items: [report(3, 10, 13), report(2, 10, 12), report(1, 10, 11, { reason: 'toxicity' })] },
    made: { total: 1, last_30_days: 1, offset: 0, limit: 25, has_more: false, items: [report(4, 12, 10, { reason: 'afk' })] },
    linked: { available: true, total: 2, accounts: [{ user: account(20, true), relation: 'deleted', deleted_at: '2026-11-20T09:00:00Z', reports: 2, last_at: '2026-11-19T10:00:00Z' }],
      items: [report(5, 20, 14), report(6, 20, 15)] } };
  const html = routed(Player, { data, busy: false, onPage: noop, returnTo: `/jugadores/${ID(10)}?tab=reports` });
  assert.match(html, /Reportes recibidos/); assert.match(html, /Personas distintas/); assert.match(html, /Partidas distintas/);
  assert.ok(html.indexOf('Trampas o hacks · 2') < html.indexOf('Insultos o comportamiento tóxico · 1'), 'most frequent reason first');
  assert.match(html, /Mismo Activision ID/); assert.match(html, /Cuenta borrada el/); assert.match(html, /Reportes de esas cuentas: 2\./);
  assert.match(html, /Reportes hechos/); assert.match(html, /1 en total y 1 en los últimos 30 días/);
  assert.match(html, new RegExp(`href="/ranked/reportes\\?jugador=${ID(10)}&amp;periodo=all"`));
  const hidden = routed(Player, { data: { ...data, linked: { available: false, total: null, accounts: [], items: [] } }, busy: false, onPage: noop, returnTo: '/jugadores' });
  assert.match(hidden, /Solo el staff con permiso de sanciones/); assert.doesNotMatch(hidden, /Cuenta borrada el/);
  const none = routed(Player, { data: { ...data, linked: { available: true, total: 0, accounts: [], items: [] } }, busy: false, onPage: noop, returnTo: '/jugadores' });
  assert.match(none, /No hay otras cuentas con este Activision ID/);
});

test('URL filters fall back safely', () => {
  assert.equal(model.reportsDays('all'), null); assert.equal(model.reportsDays('90'), 90); assert.equal(model.reportsDays('5'), 30); assert.equal(model.reportsDays(null), 30);
  assert.equal(model.reportsReason('spam'), ''); assert.equal(model.reportsOffset('-1'), 0); assert.equal(model.reportsOffset('50'), 50);
  assert.equal(model.reportsQuery({ reason: 'afk', days: null, userId: ID(1), offset: 25 }).toString(), `limit=25&offset=25&reason=afk&user_id=${ID(1)}`);
});

test('every new label exists in the six catalogues', () => {
  const keys = locale => Object.keys(JSON.parse(fs.readFileSync(`client/src/i18n/locales/${locale}.json`, 'utf8'))).filter(key => key.startsWith('manager.reports.'));
  const spanish = keys('es');
  assert.ok(spanish.length > 60);
  for (const locale of ['en', 'it', 'fr', 'pt', 'de']) assert.deepEqual(keys(locale), spanish, locale);
  const used = new Set();
  for (const file of ['client/src/pages/RankedReportsPage.jsx', 'client/src/pages/PlayerReports.jsx', 'client/src/pages/rankedReportsModel.js', 'client/src/navigation.js', 'client/src/pages/PlayerWorkspacePage.jsx'])
    for (const [, key] of fs.readFileSync(file, 'utf8').matchAll(/translate\('(manager\.reports\.[\w.]+)'/g)) used.add(key);
  for (const key of used) assert.ok(spanish.includes(key), key);
});
