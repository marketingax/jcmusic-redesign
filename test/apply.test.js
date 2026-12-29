// Run: node --test test/apply.test.js   (no network: saving and email are faked in memory)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
Object.assign(process.env, { APPLY_SAVE_TIMEOUT_MS: '100', APPLY_MAIL_TIMEOUT_MS: '100' });
const apply = require('../api/apply');
const { spamCheck, validate } = require('../lib/application');
console.error = console.warn = () => {};

let saves, mails;
function fake({ save = { success: true }, mail = 200 } = {}) {
  saves = []; mails = [];
  process.env.APPLICATION_ALERT_TO = 'owner@example.test';
  process.env.MAILGUN_API_KEY = 'fake';
  global.fetch = async (url, init) => {
    const isMail = String(url).includes('mailgun');
    if (isMail) { assert.ok(saves.length, 'saved before emailing'); mails.push(Object.fromEntries(init.body)); }
    else saves.push(JSON.parse(init.body).data);
    if ((isMail ? mail : save) === 'hang') return new Promise((_, no) => {
      const keep = setTimeout(() => {}, 5000);
      init.signal.addEventListener('abort', () => { clearTimeout(keep); no(init.signal.reason); });
    });
    return isMail ? new Response('{}', { status: mail }) : new Response(JSON.stringify(save));
  };
}
const good = {
  parent_first_name: 'Dana', parent_last_name: 'McDonald', parent_email: 'dana@example.test',
  student_first_name: 'Zoë', student_last_name: "O'Neil-DeAngelo", dob: '2014-03-09', student_phone: '',
  address: '1 Main St', city: 'Ewing', state: 'N.J.', zip: '08638',
  emergency_name: 'Dana McDonald', emergency_phone: '(609) 555-0100', principal: ['Piano'], experience: '0',
};
const spam = {
  ...good, parent_first_name: 'DwXCHvXlLDLLDZ', parent_last_name: 'rdGqdiWgPbirqy', student_first_name: 'GvTppgSlzddKRl',
  student_last_name: 'oFtSQERRARveyJ', emergency_name: 'OEjBaraIgQNVKwcb', dob: '1970-05-31', city: 'Cnzdk', state: 'Tlihmxmuw',
};
const post = async (data, extra = {}) => {
  const out = {};
  const res = { status(c) { out.code = c; return res; }, json(b) { out.body = b; return res; } };
  const { ip = String(Math.random()), ...body } = extra;
  await apply({
    method: 'POST',
    headers: { 'x-forwarded-for': ip },
    body: { id: crypto.randomUUID(), elapsedMs: 60000, trap: '', data, ...body },
  }, res);
  return out;
};

test('a real application is saved, then emailed with reply-to the applicant', async () => {
  fake();
  assert.equal((await post(good)).code, 200);
  assert.equal(saves[0].status, 'pending');
  assert.equal(mails[0].to, 'owner@example.test');
  assert.equal(mails[0]['h:Reply-To'], 'dana@example.test');
  assert.match(mails[0].text, /Zoë O'Neil-DeAngelo[\s\S]*Ewing, N\.J\. 08638/);
  assert.ok(![...mails[0].subject + mails[0].text].some((c) => c.charCodeAt(0) === 8212), 'no long dashes');
});
test('spam like the saved entries is refused out loud, not saved and not emailed', async () => {
  fake();
  const r = await post(spam);
  assert.equal(r.code, 422);
  assert.match(r.body.error, /609/);
  assert.equal(saves.length + mails.length, 0);
});
test('doubtful ones are saved, flagged and still emailed', async () => {
  for (const extra of [{ trap: 'x' }, { elapsedMs: 900 }, { trap: 'x', elapsedMs: 900 }]) {
    fake();
    assert.equal((await post(good, extra)).code, 200);
    assert.equal(saves[0].status, 'review');
    assert.match(mails[0].subject, /^Please check: /);
  }
  const check = (d) => spamCheck(validate({ ...good, ...d }).app, { trap: '', elapsedMs: 60000 }).verdict;
  assert.equal(check({ address: 'see http://x.test' }), 'review');
  assert.equal(check({ student_first_name: 'GvTppgSlzddKRl' }), 'review');
  assert.equal(check({ state: 'Ontario' }), 'ok');
});
test('a mail failure never loses or fails the application', async () => {
  for (const mail of [500, 'hang']) {
    fake({ mail });
    assert.equal((await post(good)).code, 200);
    assert.equal(saves.length, 1);
  }
  fake();
  delete process.env.APPLICATION_ALERT_TO;
  assert.equal((await post(good)).code, 200);
  assert.deepEqual([saves.length, mails.length], [1, 0]);
});
test('a failed save says so, sends nothing, and can be tried again', async () => {
  const id = crypto.randomUUID();
  for (const save of ['hang', { error: 'db down' }]) {
    fake({ save });
    assert.equal((await post(good, { id })).code, 502);
    assert.equal(mails.length, 0);
  }
  fake({ save: { error: 'duplicate key value violates unique constraint' } });
  assert.equal((await post(good, { id })).code, 200);
  assert.equal(mails.length, 1);
});
test('a double click makes one save and one email', async () => {
  fake();
  const id = crypto.randomUUID();
  const both = await Promise.all([post(good, { id }), post(good, { id })]);
  assert.deepEqual(both.map((r) => r.code), [200, 200]);
  assert.deepEqual([saves.length, mails.length], [1, 1]);
});
test('bad input, header tricks and floods', async () => {
  fake();
  for (const d of [{ dob: '2014-02-31' }, { city: ' ' }, { parent_email: 'a@b.co, c@d.co' }, { address: 'x'.repeat(201) }]) {
    assert.equal((await post({ ...good, ...d })).code, 400);
  }
  assert.equal(saves.length, 0);
  await post({ ...good, student_first_name: 'Al\r\nBcc: x@y.test', status: 'paid', ghl_contact_id: 'z' });
  assert.doesNotMatch(mails[0].subject, /[\r\n]/);
  assert.equal(saves[0].status, 'pending');
  assert.equal('ghl_contact_id' in saves[0], false);
  const codes = [];
  for (let i = 0; i < 9; i++) codes.push((await post(good, { ip: '9.9.9.9' })).code);
  assert.equal(codes.at(-1), 429);
});
