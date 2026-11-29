import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

let vite, View;
before(async () => {
  // Render real JSX against synthetic props; no API or shared DEV requests.
  vite = await createServer({ server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom', logLevel: 'error' });
  ({ AccountAccessView: View } = await vite.ssrLoadModule('/src/operations/AccountAccess.jsx'));
});
after(async () => { await vite?.close(); });

const NOW = Date.parse('2026-11-29T12:00:00Z');
const noop = () => assert.fail('SSR must not request or apply a sign-in ban');
const render = (state, props = {}) => renderToStaticMarkup(createElement(View, { state, now: NOW, writable: true, blocked: false,
  onBan: noop, onUnban: noop, onRetry: noop, ...props }));
const access = (extra = {}) => ({ status: 'ready', access: { user_id: 'a', deleted: false, staff: false, banned_until: null, inherited: [], passed_on: [], ...extra } });

test('the access box distinguishes loading, failure and a backend without 462', () => {
  assert.match(render({ status: 'loading' }), /aria-busy="true"/);
  const failed = render({ status: 'error', message: 'No se ha podido consultar CTP.' });
  assert.match(failed, /role="alert"/); assert.match(failed, /Reintentar/);
  const unsupported = render({ status: 'unsupported' });
  assert.match(unsupported, /migración 462/); assert.doesNotMatch(unsupported, /Bloquear acceso|Restaurar acceso/);
});

test('an account that can sign in offers the ban, never to staff or without writes', () => {
  const open = render(access());
  assert.match(open, /Puede iniciar sesión en CTP/); assert.match(open, /Bloquear acceso/); assert.doesNotMatch(open, /disabled/);
  assert.match(render(access({ staff: true })), /<button[^>]*disabled[^>]*>.*Bloquear acceso/);
  assert.match(render(access(), { writable: false }), /<button[^>]*disabled[^>]*>.*Bloquear acceso/);
  assert.match(render(access(), { blocked: true }), /<button[^>]*disabled[^>]*>.*Bloquear acceso/);
  const closed = render(access({ deleted: true }));
  assert.match(closed, /Cuenta cerrada/); assert.doesNotMatch(closed, /Bloquear acceso|Restaurar acceso/);
});

test('a banned account shows the end and the restore action; an expired ban reads as open', () => {
  const banned = render(access({ banned_until: '2027-11-29T00:11:31.024Z' }));
  assert.match(banned, /Acceso a CTP bloqueado/); assert.match(banned, /le quedan/); assert.match(banned, /Restaurar acceso/);
  assert.doesNotMatch(banned, /Bloquear acceso/);
  assert.match(render(access({ banned_until: '2026-11-29T11:00:00Z' })), /Puede iniciar sesión en CTP/);
});

test('what followed the account through its Activision ID is visible to staff', () => {
  const chain = render(access({ inherited: [{ source: 'login_ban', user_id: 'b', sanction_id: null, banned_until: '2027-11-29T00:11:31Z', created_at: '2026-11-29T00:20:00Z' },
    { source: 'sanction', user_id: 'b', sanction_id: 'c', banned_until: null, created_at: '2026-11-29T00:21:00Z' }],
  passed_on: [{ source: 'sanction', user_id: 'd', sanction_id: 'e', banned_until: null, created_at: '2026-11-30T00:00:00Z' }] }));
  assert.match(chain, /Heredó 2 medidas/); assert.match(chain, /Bloqueo de acceso/); assert.match(chain, /Suspensión/);
  assert.match(chain, /pasaron a 1 cuenta nueva/);
});
