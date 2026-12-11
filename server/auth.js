const express = require('express');
const bcrypt = require('bcryptjs');
const config = require('./config');
const { db } = require('./db');
const { uuid, now, token, HttpError, ah, parseJson, clampStr } = require('./util');

const COOKIE = 'td_session';
const SESSION_DAYS = 400; // effectively "stay signed in" like a native app

const DEFAULT_SETTINGS = {
  smartLists: { myDay: true, important: true, planned: true, assigned: true, all: false, completed: false },
  addToTop: true,
  moveStarredToTop: true,
  confirmDelete: true,
  completionSound: true,
  theme: 'system', // system | light | dark
  autoHideEmptySmartLists: false,
  showDueTodayInMyDay: false,
  weekStart: 0,
};

const DEFAULT_CATEGORIES = [
  { name: 'Red category', color: '#e74856' },
  { name: 'Orange category', color: '#f7630c' },
  { name: 'Yellow category', color: '#ffb900' },
  { name: 'Green category', color: '#16c60c' },
  { name: 'Blue category', color: '#0078d4' },
  { name: 'Purple category', color: '#8764b8' },
];

function userCount() {
  return db().prepare('SELECT COUNT(*) n FROM users').get().n;
}

function registrationOpen() {
  if (userCount() === 0) return true;
  const row = db().prepare("SELECT value FROM meta WHERE key='allowRegistration'").get();
  return row ? row.value === '1' : config.allowRegistration;
}

function createUser({ username, password, displayName, isAdmin }) {
  const id = uuid();
  const t = now();
  db().transaction(() => {
    db().prepare(`INSERT INTO users(id,username,display_name,password_hash,is_admin,settings,categories,created_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(id, username, displayName || username, bcrypt.hashSync(password, 11),
      isAdmin ? 1 : 0, JSON.stringify(DEFAULT_SETTINGS), JSON.stringify(DEFAULT_CATEGORIES), t);
    const listId = uuid();
    db().prepare(`INSERT INTO lists(id,owner_id,name,emoji,theme,is_default,created_at,updated_at)
      VALUES(?,?,?,?,?,1,?,?)`).run(listId, id, 'Tasks', null, 'blue', t, t);
    db().prepare(`INSERT INTO list_members(list_id,user_id,role,position,joined_at) VALUES(?,?,'owner',0,?)`).run(listId, id, t);
  })();
  return id;
}

function publicUser(u) {
  return {
    id: u.id, username: u.username, displayName: u.display_name, isAdmin: !!u.is_admin,
    settings: { ...DEFAULT_SETTINGS, ...parseJson(u.settings, {}), smartLists: { ...DEFAULT_SETTINGS.smartLists, ...(parseJson(u.settings, {}).smartLists || {}) } },
    categories: parseJson(u.categories, DEFAULT_CATEGORIES),
  };
}

function isSecure(req) {
  if (config.secureCookies !== undefined) return ['1', 'true', 'yes'].includes(String(config.secureCookies).toLowerCase());
  return req.secure;
}

function startSession(req, res, userId) {
  const t = token();
  db().prepare('INSERT INTO sessions(token,user_id,user_agent,created_at,last_seen) VALUES(?,?,?,?,?)')
    .run(t, userId, clampStr(req.headers['user-agent'], 300), now(), now());
  res.cookie(COOKIE, t, {
    httpOnly: true, sameSite: 'lax', secure: isSecure(req), path: '/', maxAge: SESSION_DAYS * 86400000,
  });
}

function readCookie(req, name) {
  const h = req.headers.cookie;
  if (!h) return null;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** Populates req.user if a valid session cookie is present. */
function loadUser(req, _res, next) {
  const t = readCookie(req, COOKIE);
  if (t) {
    const s = db().prepare('SELECT * FROM sessions WHERE token=?').get(t);
    if (s) {
      const u = db().prepare('SELECT * FROM users WHERE id=?').get(s.user_id);
      if (u) {
        req.user = u;
        req.sessionToken = t;
        // refresh last_seen at most every 10 minutes
        if (Date.now() - Date.parse(s.last_seen) > 600000) {
          db().prepare('UPDATE sessions SET last_seen=? WHERE token=?').run(now(), t);
        }
      }
    }
  }
  next();
}

function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Not signed in'));
  next();
}
function requireAdmin(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Not signed in'));
  if (!req.user.is_admin) return next(new HttpError(403, 'Admin only'));
  next();
}

// Very small brute-force guard: 10 failures per IP per 15 minutes.
const failures = new Map();
function tooMany(ip) {
  const f = failures.get(ip);
  if (!f) return false;
  if (Date.now() - f.first > 15 * 60000) { failures.delete(ip); return false; }
  return f.count >= 10;
}
function fail(ip) {
  const f = failures.get(ip);
  if (!f || Date.now() - f.first > 15 * 60000) failures.set(ip, { first: Date.now(), count: 1 });
  else f.count++;
}

const router = express.Router();

router.get('/status', (req, res) => {
  res.json({ registrationOpen: registrationOpen(), firstRun: userCount() === 0, signedIn: !!req.user, version: config.version });
});

router.post('/register', ah(async (req, res) => {
  if (!registrationOpen()) throw new HttpError(403, 'Registration is closed. Ask the admin to create your account.');
  const username = clampStr(req.body.username, 64).trim();
  const password = String(req.body.password || '');
  if (!/^[A-Za-z0-9._@-]{2,64}$/.test(username)) throw new HttpError(400, 'Username: 2–64 letters, numbers, . _ @ -');
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (db().prepare('SELECT 1 FROM users WHERE username=?').get(username)) throw new HttpError(409, 'That username is taken');
  const first = userCount() === 0;
  const id = createUser({ username, password, displayName: clampStr(req.body.displayName, 80).trim() || username, isAdmin: first });
  startSession(req, res, id);
  res.json({ ok: true });
}));

router.post('/login', ah(async (req, res) => {
  const ip = req.ip;
  if (tooMany(ip)) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
  const u = db().prepare('SELECT * FROM users WHERE username=?').get(String(req.body.username || '').trim());
  if (!u || !bcrypt.compareSync(String(req.body.password || ''), u.password_hash)) {
    fail(ip);
    throw new HttpError(401, 'Wrong username or password');
  }
  failures.delete(ip);
  startSession(req, res, u.id);
  res.json({ ok: true });
}));

router.post('/logout', (req, res) => {
  if (req.sessionToken) db().prepare('DELETE FROM sessions WHERE token=?').run(req.sessionToken);
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => res.json(publicUser(req.user)));

router.post('/password', requireAuth, ah(async (req, res) => {
  const { current, next: nextPw } = req.body || {};
  if (!bcrypt.compareSync(String(current || ''), req.user.password_hash)) throw new HttpError(400, 'Current password is wrong');
  if (String(nextPw || '').length < 8) throw new HttpError(400, 'New password must be at least 8 characters');
  db().prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(String(nextPw), 11), req.user.id);
  db().prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(req.user.id, req.sessionToken);
  res.json({ ok: true });
}));

module.exports = {
  router, loadUser, requireAuth, requireAdmin, publicUser, createUser, registrationOpen, DEFAULT_SETTINGS,
};
