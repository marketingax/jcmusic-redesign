// Run: node --test test/api.test.js   (no packages, no network: HighLevel is faked in memory)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
process.env.GHL_PRIVATE_TOKEN = 'fake-token';
process.env.GHL_LOCATION_ID = 'loc';
process.env.GHL_TIMEOUT_MS = '100';
delete process.env.SESSION_SECRET;
const crypto = require('node:crypto');
const ghl = require('../lib/ghl');

let calls = [];
function fake(handler) {
  calls = [];
  global.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body && JSON.parse(init.body) });
    const r = handler(String(url), init);
    if (r === 'hang') return new Promise((_, no) => {
      const keep = setTimeout(() => {}, 5000);
      init.signal.addEventListener('abort', () => { clearTimeout(keep); no(init.signal.reason); });
    });
    return new Response(JSON.stringify(r.body || {}), { status: r.status || 200 });
  };
}
async function run(path, { ip = String(Math.random()), headers = {}, ...req } = {}) {
  const out = { headers: {} };
  const res = {
    status(c) { out.code = c; return res; }, json(b) { out.body = b; return res; },
    setHeader(k, v) { out.headers[k] = v; }, end() { return res; },
  };
  await require(path)({ method: 'POST', query: {}, headers: { host: 'x', 'x-forwarded-for': ip, ...headers }, ...req }, res);
  return out;
}
const contact = { id: 'c1', email: 'a@b.co', firstName: '<b>Al</b>' };

test('a login signed with the old public fallback secret is refused', () => {
  const exp = String(Date.now() + 1e6);
  const sig = crypto.createHmac('sha256', 'insecure-dev-secret-change-me').update(exp).digest('hex');
  assert.equal(ghl.verifySession(`${exp}.${sig}`), false);
  assert.equal(ghl.verifySession(ghl.createSession()), true);
});
test('login link: sent, unknown email, lookup down, send refused, HighLevel hanging', async () => {
  const lookup = { body: { contacts: [contact] } };
  fake((u) => (u.includes('/contacts/') ? lookup : {}));
  let r = await run('../api/portal-login', { body: { email: 'A@b.co' } });
  assert.equal(r.code, 200);
  assert.ok(!calls.at(-1).body.html.includes('<b>Al'));
  fake(() => ({ body: { contacts: [] } }));
  assert.equal((await run('../api/portal-login', { body: { email: 'no@b.co' } })).code, 200);
  fake(() => ({ status: 500 }));
  assert.equal((await run('../api/portal-login', { body: { email: 'a1@b.co' } })).code, 503);
  fake((u) => (u.includes('/contacts/') ? lookup : { status: 422 }));
  assert.equal((await run('../api/portal-login', { body: { email: 'a@b.co' } })).code, 503);
  fake(() => 'hang');
  assert.equal((await run('../api/portal-login', { body: { email: 'a2@b.co' } })).code, 503);
});
test('writes are never repeated', async () => {
  fake(() => ({ status: 500 }));
  await ghl.ghlFetch('/x', { method: 'POST', body: {} });
  assert.equal(calls.length, 1);
});
test('admin password: wrong, guessing slowed, right', async () => {
  process.env.ADMIN_PASSWORD = 'correct';
  for (let i = 0; i < 10; i++) assert.equal((await run('../api/login', { ip: '9', body: { password: 'x' } })).code, 401);
  assert.equal((await run('../api/login', { ip: '9', body: { password: 'x' } })).code, 429);
  assert.equal((await run('../api/login', { ip: '8', body: { password: 'correct' } })).code, 200);
  assert.equal((await run('../api/login', { ip: '7', body: { password: 5 } })).code, 401);
});
test('an invoice with no owner on it, or another owner, cannot be opened', async () => {
  const cookie = `jc_portal=${ghl.createPortalSession('c1')}`;
  for (const [details, code] of [[undefined, 403], [{ id: 'c2' }, 403], [{ id: 'c1' }, 200]]) {
    fake(() => ({ body: { _id: 'i1', contactDetails: details } }));
    assert.equal((await run('../api/portal/pay', { headers: { cookie }, body: { invoiceId: 'i1' } })).code, code);
  }
});
test('a broken cookie is a logged-out visitor, not a crash', async () => {
  fake(() => ({}));
  assert.equal((await run('../api/portal/me', { headers: { cookie: 'x=%E0%A4%A; jc_portal=1' } })).code, 401);
});
test('recording a payment: no answer never says to try again', async () => {
  const cookie = `jc_session=${ghl.createSession()}`;
  const body = { contactId: 'c1', name: 'Al 1 Month', amount: 200, method: 'cash' };
  for (const [stuck, words] of [[/\/invoices\/$/, /may already exist/], [/record-payment/, /Do not enter it again/]]) {
    fake((u, i) => (i.method === 'POST' && stuck.test(u) ? 'hang' : { body: { contact, _id: 'i1' } }));
    const r = await run('../api/admin/record-payment', { headers: { cookie }, body });
    assert.equal(r.code, 504, JSON.stringify(r.body));
    assert.match(r.body.error, words);
    assert.ok(!r.body.detail);
    assert.equal(calls.filter((c) => stuck.test(c.url)).length, 1);
  }
});
