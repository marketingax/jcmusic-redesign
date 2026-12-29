// Checks a student application: is it complete, and does it look like spam.
'use strict';

const LIMITS = {
  parent_first_name: 60, parent_last_name: 60, parent_email: 254,
  student_first_name: 60, student_last_name: 60, dob: 10, student_phone: 30,
  address: 200, city: 80, state: 40, zip: 12,
  emergency_name: 120, emergency_phone: 30,
};
const REQUIRED = {
  student_first_name: 'student first name', student_last_name: 'student last name',
  dob: 'date of birth', address: 'address', city: 'city', state: 'state', zip: 'zip',
  emergency_name: 'emergency contact name', emergency_phone: 'emergency contact phone',
};
const PRINCIPALS = ['Voice', 'Piano', 'Theory', 'Production'];
const EXPERIENCE = ['0', '1', '2', '3', '4+'];
const STATES = new Set(('al ak az ar ca co ct de dc fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa pr ri sc sd tn tx ut vt va wa wv wi wy '
  + 'alabama alaska arizona arkansas california colorado connecticut delaware districtofcolumbia florida georgia hawaii idaho illinois indiana iowa kansas kentucky louisiana maine maryland '
  + 'massachusetts michigan minnesota mississippi missouri montana nebraska nevada newhampshire newjersey newmexico newyork northcarolina northdakota ohio oklahoma oregon pennsylvania puertorico '
  + 'rhodeisland southcarolina southdakota tennessee texas utah vermont virginia washington westvirginia wisconsin wyoming').split(' '));

// One line of plain text: no control characters, so nothing can leak into email headers.
const clean = (v) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();

function validate(raw) {
  const app = {};
  for (const [key, max] of Object.entries(LIMITS)) {
    app[key] = clean(raw[key]);
    if (app[key].length > max) return { error: `Please shorten the ${key.replace(/_/g, ' ')}.` };
  }
  for (const [key, label] of Object.entries(REQUIRED)) {
    if (!app[key]) return { error: `Please fill in the ${label}.` };
  }
  if (app.parent_email && !/^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/.test(app.parent_email)) {
    return { error: 'Please check the email address.' };
  }
  const born = /^\d{4}-\d{2}-\d{2}$/.test(app.dob) ? new Date(`${app.dob}T00:00:00Z`) : new Date(NaN);
  if (Number.isNaN(born.getTime()) || born.toISOString().slice(0, 10) !== app.dob
    || born > new Date() || born.getUTCFullYear() < 1900) {
    return { error: 'Please check the date of birth.' };
  }
  if (app.emergency_phone.replace(/\D/g, '').length < 7) return { error: 'Please check the emergency contact phone.' };
  app.principal = PRINCIPALS.filter((p) => Array.isArray(raw.principal) && raw.principal.includes(p));
  app.experience = EXPERIENCE.includes(raw.experience) ? raw.experience : '0';
  return { app };
}

// "DwXCHvXlLDLLDZ": capitals scattered through one word. All 30 spam entries saved up to
// Dec 2026 had this in at least four of their five names. McDonald and DeAngelo do not match.
const scrambled = (v) => v.split(/[\s'-]+/).some((w) => (w.match(/\p{Ll}(?=\p{Lu})/gu) || []).length >= 3);
const hasLink = (v) => /https?:|www\.|<a\b|\[url/i.test(v);

// block: certain spam, refused with a message a person could act on.
// review: doubtful, saved and flagged, and Jerry is still told.
function spamCheck(app, { trap, elapsedMs }) {
  const reasons = [];
  let points = 0;
  const add = (n, why) => { points += n; reasons.push(why); };
  const names = [app.parent_first_name, app.parent_last_name, app.student_first_name, app.student_last_name, app.emergency_name];
  const odd = names.filter(scrambled).length;
  if (odd) add(odd * 2, `${odd} scrambled name${odd > 1 ? 's' : ''}`);
  if ([...names, app.address, app.city, app.state, app.zip].some(hasLink)) add(2, 'link in a field');
  if (clean(trap)) add(2, 'hidden field filled in');
  if (!Number.isFinite(elapsedMs) || elapsedMs < 4000) add(2, 'filled in too fast');
  if (!STATES.has(app.state.toLowerCase().replace(/[^a-z]/g, ''))) add(1, 'state not recognized');
  if (app.dob === '1970-05-31') add(1, 'birth date used by past spam');
  return { verdict: points >= 6 ? 'block' : points >= 2 ? 'review' : 'ok', reasons };
}

module.exports = { validate, spamCheck };
