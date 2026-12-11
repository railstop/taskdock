const crypto = require('crypto');

const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const token = (n = 32) => crypto.randomBytes(n).toString('base64url');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isIso = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s));
const isId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(s);

function clampStr(v, max, fallback = '') {
  if (v === undefined || v === null) return fallback;
  return String(v).slice(0, max);
}

/** Wrap async route handlers so thrown errors reach the error middleware. */
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function parseJson(s, d) {
  try { return s ? JSON.parse(s) : d; } catch { return d; }
}

module.exports = { uuid, now, token, HttpError, isDate, isIso, isId, clampStr, ah, parseJson };
