'use strict';
// Student application: check it, save it, then tell Jerry. The save always comes first, and a
// failed alert never turns a saved application into an error.
const { tooMany, clientIp } = require('../lib/ghl');
const { validate, spamCheck } = require('../lib/application');

const SAVE_URL = 'https://jftonyjcndrmixnlvdvy.supabase.co/functions/v1/jcmusic-onboarding';
const SAVE_TIMEOUT_MS = () => Number(process.env.APPLY_SAVE_TIMEOUT_MS) || 15000;
const MAIL_TIMEOUT_MS = () => Number(process.env.APPLY_MAIL_TIMEOUT_MS) || 8000;
const CALL = 'please call (609) 920-0033.';

async function save(row) {
  try {
    const r = await fetch(SAVE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'submit_application', data: row }),
      signal: AbortSignal.timeout(SAVE_TIMEOUT_MS()),
    });
    const d = await r.json();
    if (d && d.success) return true;
    // The page sends the same id when someone tries again, so this one is already saved.
    if (d && /duplicate key/i.test(String(d.error))) return true;
    console.error('[apply] not saved', row.id, r.status);
  } catch (e) {
    console.error('[apply] not saved', row.id, e && e.name);
  }
  return false;
}

async function alertJerry(app, id, check) {
  const { APPLICATION_ALERT_TO: to, MAILGUN_API_KEY: key } = process.env;
  const domain = process.env.MAILGUN_DOMAIN || 'mg.marketingax.com';
  const missing = [!to && 'APPLICATION_ALERT_TO', !key && 'MAILGUN_API_KEY'].filter(Boolean);
  if (missing.length) {
    console.error('[apply] saved but no alert sent, missing setting', missing.join(', '), id);
    return;
  }
  const name = `${app.student_first_name} ${app.student_last_name}`;
  const parent = `${app.parent_first_name} ${app.parent_last_name}`.trim();
  const review = check.verdict === 'review';
  const lines = [
    `New student application from ${name}.`,
    review ? `Please check this one, it may be spam: ${check.reasons.join(', ')}.` : null,
    '',
    `Student: ${name}`,
    `Date of birth: ${app.dob}`,
    `Student phone: ${app.student_phone || 'not given'}`,
    `Parent or guardian: ${parent || 'not given'}`,
    `Email: ${app.parent_email || 'not given'}`,
    `Address: ${app.address}, ${app.city}, ${app.state} ${app.zip}`,
    `Emergency contact: ${app.emergency_name}, ${app.emergency_phone}`,
    `Interested in: ${app.principal.join(', ') || 'not given'}`,
    `Experience: ${app.experience === '0' ? 'Beginner' : `${app.experience} years`}`,
    '',
    app.parent_email ? 'Reply to this email to answer them.' : 'They did not give an email, so please call.',
    `Application number: ${id}`,
  ].filter((l) => l !== null);
  const form = new URLSearchParams({
    from: `JC Music Website <website@${domain}>`,
    to,
    subject: `${review ? 'Please check: ' : ''}New student application: ${name}`,
    text: lines.join('\n'),
  });
  if (app.parent_email) form.set('h:Reply-To', app.parent_email);
  try {
    const r = await fetch(`https://api.mailgun.net/v3/${domain}/messages`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`api:${key}`).toString('base64')}` },
      body: form,
      signal: AbortSignal.timeout(MAIL_TIMEOUT_MS()),
    });
    if (!r.ok) console.error('[apply] saved but alert refused', id, r.status);
  } catch (e) {
    console.error('[apply] saved but alert failed', id, e && e.name);
  }
}

// A double click shares the first click's work: one save, one email.
const recent = new Map();

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  if (!body || typeof body !== 'object') return res.status(400).json({ error: 'Please fill in the form.' });
  const id = String(body.id || '').toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
    return res.status(400).json({ error: 'Please reload the page and try again.' });
  }

  let work = recent.get(id);
  if (!work) {
    if (tooMany(`apply:${clientIp(req)}`, 8, 10 * 60000)) {
      return res.status(429).json({ error: `Too many tries. Wait a few minutes, or ${CALL}` });
    }
    const { app, error } = validate(body.data && typeof body.data === 'object' ? body.data : {});
    if (error) return res.status(400).json({ error });
    const check = spamCheck(app, { trap: body.trap, elapsedMs: Number(body.elapsedMs ?? NaN) });
    if (check.verdict === 'block') {
      console.warn('[apply] refused as spam', check.reasons.join(', '));
      return res.status(422).json({ error: `We could not accept this application online. To apply, ${CALL}` });
    }
    if (recent.size > 1000) recent.clear();
    work = (async () => {
      const saved = await save({ ...app, id, status: check.verdict === 'review' ? 'review' : 'pending' });
      if (saved) await alertJerry(app, id, check);
      else recent.delete(id);
      return saved;
    })();
    recent.set(id, work);
  }
  if (await work) return res.status(200).json({ success: true, applicationId: id });
  return res.status(502).json({ error: `We could not save your application. Please try again, or ${CALL}` });
};
