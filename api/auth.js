// Accounts: sign up and sign in for students (email + roll number) and faculty (email + employee ID).
// Stored in the fc_users table (Neon Postgres). The roll number / employee ID is kept only as a salted scrypt hash.
const crypto = require('crypto');
const db = require('./_db');

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const ROLL_RE = /^\d{6,12}$/;                     // student roll number: digits only
const EMP_RE = /^[A-Za-z]{2,5}-?\d{2,8}$/;        // faculty employee ID, e.g. FAC-2091
const attempts = new Map();                       // simple per-IP throttle (per warm instance)

const normId = (role, v) => role === 'faculty' ? String(v || '').trim().toUpperCase().replace(/^([A-Z]+)(\d)/, '$1-$2') : String(v || '').trim();
function hashId(id) { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(id, salt, 32).toString('hex'); }
function checkId(id, stored) {
  const [salt, h] = String(stored || '').split(':'); if (!salt || !h) return false;
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(id, salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const pub = u => ({ email: u.email, role: u.role, name: u.name, profileId: u.profile_id || null });

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  if (!db.enabled()) return res.status(503).json({ error: 'Accounts are unavailable right now. Use the demo account.' });
  let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b) return res.status(400).json({ error: 'Bad request.' });

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x';
  const now = Date.now(), a = (attempts.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
  if (a.length >= 30) return res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' });
  a.push(now); attempts.set(ip, a);

  const role = b.role === 'faculty' ? 'faculty' : 'student';
  const email = String(b.email || '').trim().toLowerCase().slice(0, 200);
  const id = normId(role, b.id).slice(0, 40);
  const idName = role === 'student' ? 'roll number' : 'employee ID';

  try {
    if (b.action === 'signup') {
      const name = String(b.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      if (!name || !email || !id) return res.status(400).json({ error: 'Please fill in all fields.', field: !name ? 'name' : !email ? 'email' : 'id' });
      if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address, like name@thapar.edu.', field: 'email' });
      if (role === 'student' && !ROLL_RE.test(id)) return res.status(400).json({ error: 'Roll number should be 6–12 digits.', field: 'id' });
      if (role === 'faculty' && !EMP_RE.test(id)) return res.status(400).json({ error: 'Employee ID should look like FAC-2091.', field: 'id' });
      const profileId = role === 'faculty' ? String(b.profileId || '').slice(0, 80) || null : null;
      const user = { email, role, name, id_hash: hashId(id), profile_id: profileId };
      if (!(await db.addUser(user))) return res.status(409).json({ error: 'An account with this email already exists. Sign in instead.', field: 'email' });
      return res.status(201).json({ user: pub(user) });
    }
    if (b.action === 'login') {
      if (!email && !id) return res.status(400).json({ error: `Please enter your username and ${idName}.`, code: 'missing_both' });
      if (!email) return res.status(400).json({ error: 'Please enter your username.', code: 'missing_username' });
      if (!id) return res.status(400).json({ error: `Please enter your ${idName}.`, code: 'missing_id' });
      if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Your username is your email address, like name@thapar.edu.', code: 'bad_username' });
      const u = await db.getUser(email);
      if (!u || u.role !== role) return res.status(401).json({ error: `Invalid username. No ${role} account uses this email.`, code: 'invalid_username' });
      if (!checkId(id, u.id_hash)) return res.status(401).json({ error: `Invalid ${idName} for this username.`, code: 'invalid_id' });
      return res.status(200).json({ user: pub(u) });
    }
    return res.status(400).json({ error: 'Bad request.' });
  } catch (e) {
    return res.status(500).json({ error: 'Something went wrong on our side. Try again.' });
  }
};
