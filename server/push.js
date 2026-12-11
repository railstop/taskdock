// Web Push (VAPID). Works on desktop Chrome/Edge/Firefox/Safari, Android, and
// iOS/iPadOS 16.4+ when the app is added to the Home Screen.
const webpush = require('web-push');
const config = require('./config');
const { db } = require('./db');
const { uuid, now } = require('./util');

let keys = null;

function init() {
  if (config.vapidPublicKey && config.vapidPrivateKey) {
    keys = { publicKey: config.vapidPublicKey, privateKey: config.vapidPrivateKey };
  } else {
    const row = db().prepare("SELECT value FROM meta WHERE key='vapid'").get();
    if (row) keys = JSON.parse(row.value);
    else {
      keys = webpush.generateVAPIDKeys();
      db().prepare("INSERT INTO meta(key,value) VALUES('vapid',?)").run(JSON.stringify(keys));
      console.log('[push] generated VAPID keys (stored in database)');
    }
  }
  webpush.setVapidDetails(config.vapidSubject, keys.publicKey, keys.privateKey);
}

const publicKey = () => keys.publicKey;

function subscribe(userId, sub, userAgent) {
  if (!sub || typeof sub.endpoint !== 'string' || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
    const e = new Error('Invalid subscription'); e.status = 400; throw e;
  }
  db().prepare(`INSERT INTO push_subscriptions(id,user_id,endpoint,keys,user_agent,created_at)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, keys=excluded.keys, user_agent=excluded.user_agent`)
    .run(uuid(), userId, sub.endpoint, JSON.stringify(sub.keys), (userAgent || '').slice(0, 300), now());
}

function unsubscribe(userId, endpoint) {
  db().prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').run(userId, endpoint);
}

async function sendToUser(userId, payload) {
  const subs = db().prepare('SELECT * FROM push_subscriptions WHERE user_id=?').all(userId);
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: JSON.parse(s.keys) }, JSON.stringify(payload), {
        TTL: 60 * 60 * 24, urgency: 'high', topic: payload.tag ? String(payload.tag).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) : undefined,
      });
      sent++;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        db().prepare('DELETE FROM push_subscriptions WHERE id=?').run(s.id);
      } else {
        console.warn('[push] send failed', err.statusCode || '', err.body || err.message);
      }
    }
  }));
  return { devices: subs.length, sent };
}

module.exports = { init, publicKey, subscribe, unsubscribe, sendToUser };
