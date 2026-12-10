/**
 * API-level functional / regression / acceptance checks against a running FinTrack server.
 *   E2E_BASE=http://localhost:3000 E2E_EMAIL=... E2E_PASSWORD=... node tests/e2e/api.e2e.cjs
 * Use a throwaway test account: the script resets that account's demo wallet.
 * Exit code 1 if any check fails. Writes a JSON report when E2E_REPORT is set.
 */
const fs = require('fs');

const BASE = process.env.E2E_BASE || 'http://localhost:3000';
const EMAIL = process.env.E2E_EMAIL;
const PASSWORD = process.env.E2E_PASSWORD;
if (!EMAIL || !PASSWORD) {
  console.error('Set E2E_EMAIL and E2E_PASSWORD for a test account.');
  process.exit(2);
}

const jar = new Map();
const keep = (res) => {
  for (const c of res.headers.getSetCookie?.() || []) {
    const [kv] = c.split(';');
    const i = kv.indexOf('=');
    jar.set(kv.slice(0, i), kv.slice(i + 1));
  }
};
const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
async function call(method, path, { form, data } = {}) {
  const headers = { cookie: cookie(), origin: BASE };
  let body;
  if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
  if (data) { headers['content-type'] = 'application/json'; body = JSON.stringify(data); }
  const t0 = Date.now();
  const res = await fetch(BASE + path, { method, headers, body, redirect: 'manual' });
  keep(res);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, ms: Date.now() - t0 };
}

const results = [];
const check = (group, name, ok, detail = '') => {
  results.push({ group, name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}${detail ? '  — ' + detail : ''}`);
};

(async () => {
  // ---- auth
  const csrf = (await call('GET', '/api/auth/csrf')).json.csrfToken;
  await call('POST', '/api/auth/callback/credentials', { form: { csrfToken: csrf, email: EMAIL, password: PASSWORD, json: 'true' } });
  const sess = (await call('GET', '/api/auth/session')).json;
  check('auth', 'sign in with credentials', sess?.user?.email === EMAIL);
  const anon = await fetch(BASE + '/api/paper');
  check('auth', 'paper API refuses anonymous requests', anon.status === 401, `status ${anon.status}`);

  // ---- predictions / track record / history
  const tr = {};
  for (const d of [7, 30, 90]) tr[d] = (await call('GET', `/api/track-record?days=${d}`)).json;
  check('track-record', 'directional rule metrics present', typeof tr[30]?.directionalRule?.hits === 'number', JSON.stringify(tr[30]?.directionalRule));
  check('track-record', '7d <= 30d <= 90d', tr[7].verified <= tr[30].verified && tr[30].verified <= tr[90].verified, `${tr[7].verified}/${tr[30].verified}/${tr[90].verified}`);
  check('track-record', 'rule text mentions the threshold', /Directional rule/.test(tr[30].ruleText || ''));
  check('track-record', 'strict 3h score still reported', typeof tr[30].accuracy === 'number', `strict ${tr[30].accuracy}%`);
  const hist = (await call('GET', '/api/history')).json;
  check('history', 'past-week events returned', Array.isArray(hist?.similarEvents), `${hist?.similarEvents?.length} events over ${hist?.daysCovered?.length} days`);
  check('history', 'data coverage shown', typeof hist?.stats?.dataCoverage === 'string' && hist.stats.dataCoverage.includes('→'), hist?.stats?.dataCoverage);
  const news = await call('GET', '/api/news');
  check('news', 'news feed loads', news.status === 200, `${news.ms} ms`);

  // ---- spot demo
  const post = (b) => call('POST', '/api/paper', { data: b });
  const get = async () => (await call('GET', '/api/paper')).json;
  let r = await post({ action: 'reset' });
  let g = await get();
  check('spot', 'reset gives 10,000 USDT + 0.1 BTC', r.status === 200 && g.account.cashUsd === 10000 && Math.abs(g.account.btc - 0.1) < 1e-9, r.json?.message);
  const px = g.price;
  r = await post({ side: 'BUY', type: 'MARKET', amountUsd: 500 });
  g = await get();
  check('spot', 'market buy $500', r.status === 200 && Math.abs(g.account.cashUsd - 9500) < 0.01, r.json?.message || r.json?.error);
  r = await post({ side: 'SELL', type: 'MARKET', qtyBtc: 0.01 });
  check('spot', 'market sell 0.01 BTC', r.status === 200, r.json?.message || r.json?.error);
  r = await post({ side: 'SELL', type: 'MARKET', qtyBtc: 50 });
  check('spot', 'cannot sell more BTC than held', r.status === 400, r.json?.error);
  r = await post({ side: 'BUY', type: 'LIMIT', qtyBtc: 0.01, price: Math.round(px * 0.8) });
  g = await get();
  const limitOrder = g.openOrders.find((o) => o.market !== 'FUTURES' && o.type === 'LIMIT');
  check('spot', 'limit buy rests as an open order and locks USDT', r.status === 200 && limitOrder && g.account.lockedUsd > 0, r.json?.message || r.json?.error);
  r = await post({ side: 'SELL', type: 'STOP', qtyBtc: 0.01, price: Math.round(px * 0.9) });
  check('spot', 'stop-loss sell placed', r.status === 200, r.json?.message || r.json?.error);
  r = await post({ side: 'SELL', type: 'STOP', qtyBtc: 0.01, price: Math.round(px * 1.1) });
  check('spot', 'stop-loss above market refused', r.status === 400, r.json?.error);
  g = await get();
  for (const o of g.openOrders.filter((o) => o.market !== 'FUTURES')) await post({ action: 'cancel', orderId: o._id });
  g = await get();
  check('spot', 'cancel releases locked funds', g.openOrders.filter((o) => o.market !== 'FUTURES').length === 0 && g.account.lockedUsd === 0 && g.account.lockedBtc === 0);

  // ---- futures demo (shares the USDT wallet)
  const before = g.account.cashUsd;
  r = await post({ action: 'futuresOpen', side: 'LONG', type: 'MARKET', leverage: 10, marginUsd: 100 });
  g = await get();
  const long = g.futures.positions.find((p) => p.side === 'LONG');
  check('futures', 'open 10x long with 100 USDT margin', r.status === 200 && long && Math.abs(long.marginUsd - 100) < 1e-6, r.json?.message || r.json?.error);
  check('futures', 'margin + fee comes from the shared USDT wallet', Math.abs(before - g.account.cashUsd - (100 + 1000 * 0.0005)) < 0.01, `${before} -> ${g.account.cashUsd}`);
  check('futures', 'position shows mark, liq. price, PnL and ROE', long && long.liquidationPrice > 0 && typeof long.unrealizedPnlUsd === 'number' && typeof long.roePct === 'number');
  r = await post({ action: 'futuresOpen', side: 'SHORT', type: 'MARKET', leverage: 5, marginUsd: 50, takeProfit: Math.round(px * 0.9), stopLoss: Math.round(px * 1.05) });
  g = await get();
  check('futures', 'a short can be open at the same time', r.status === 200 && g.futures.positions.length === 2, r.json?.message || r.json?.error);
  r = await post({ action: 'futuresOpen', side: 'LONG', type: 'MARKET', leverage: 10, marginUsd: 100, stopLoss: Math.round(px * 1.01) });
  check('futures', 'stop-loss above entry for a long is refused', r.status === 400, r.json?.error);
  r = await post({ action: 'futuresTpsl', positionId: long._id, takeProfit: Math.round(px * 1.05), stopLoss: Math.round(px * 0.97) });
  g = await get();
  check('futures', 'TP/SL can be set on an open position', r.status === 200 && g.futures.positions.find((p) => p._id === long._id)?.stopLoss === Math.round(px * 0.97), r.json?.message || r.json?.error);
  r = await post({ action: 'futuresOpen', side: 'LONG', type: 'LIMIT', leverage: 3, marginUsd: 40, price: Math.round(px * 0.7) });
  g = await get();
  const fo = g.openOrders.find((o) => o.market === 'FUTURES');
  check('futures', 'limit long below market rests as an open order', r.status === 200 && fo, r.json?.message || r.json?.error);
  r = await post({ action: 'cancel', orderId: fo?._id });
  check('futures', 'futures limit order can be cancelled', r.status === 200, r.json?.message || r.json?.error);
  r = await post({ action: 'futuresClose', positionId: long._id, fraction: 0.5 });
  g = await get();
  check('futures', 'close 50% leaves half the position open', r.status === 200 && Math.abs(g.futures.positions.find((p) => p._id === long._id)?.marginUsd - 50) < 1e-6, r.json?.message || r.json?.error);
  r = await post({ action: 'futuresCloseAll' });
  g = await get();
  check('futures', 'close all closes every position', r.status === 200 && g.futures.positions.length === 0 && g.futures.history.length >= 2, r.json?.message);
  check('futures', 'closed positions appear in history with realized PnL', g.futures.history.every((h) => typeof h.realizedPnlUsd === 'number' && h.closeReason));
  check('futures', 'no USDT left locked after everything is closed', g.account.lockedUsd === 0 && g.account.futuresMarginUsd === 0);
  r = await post({ action: 'futuresOpen', side: 'LONG', type: 'MARKET', leverage: 500, marginUsd: 10 });
  check('futures', 'leverage over 125x refused', r.status === 400, r.json?.error);
  r = await post({ action: 'futuresOpen', side: 'LONG', type: 'MARKET', leverage: 10, marginUsd: 1e9 });
  check('futures', 'margin above balance refused', r.status === 400, r.json?.error);
  await post({ action: 'reset' });

  // ---- load: 40 concurrent reads of the main public/authenticated endpoints
  const paths = ['/api/news', '/api/track-record?days=7', '/api/history', '/api/paper'];
  const t0 = Date.now();
  const many = await Promise.all(Array.from({ length: 40 }, (_, i) => call('GET', paths[i % paths.length])));
  const lat = many.map((m) => m.ms).sort((a, b) => a - b);
  const ok = many.filter((m) => m.status === 200).length;
  check('load', '40 concurrent requests all succeed', ok === 40, `${ok}/40 ok · p50 ${lat[20]} ms · p95 ${lat[37]} ms · wall ${Date.now() - t0} ms`);

  const failed = results.filter((x) => !x.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (process.env.E2E_REPORT) fs.writeFileSync(process.env.E2E_REPORT, JSON.stringify(results, null, 2));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
