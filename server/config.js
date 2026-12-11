const path = require('path');
const pkg = require('../package.json');

const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));

function bool(v, d) {
  if (v === undefined || v === '') return d;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

module.exports = {
  version: pkg.version,
  port: parseInt(process.env.PORT || '8080', 10),
  dataDir,
  dbFile: path.join(dataDir, 'taskdock.db'),
  attachmentsDir: path.join(dataDir, 'attachments'),
  backupDir: path.resolve(process.env.BACKUP_DIR || path.join(dataDir, 'backups')),
  backupTime: process.env.BACKUP_TIME || '03:00', // local time (set TZ), "off" disables
  backupKeep: parseInt(process.env.BACKUP_KEEP || '14', 10),
  allowRegistration: bool(process.env.ALLOW_REGISTRATION, true), // first user can always register
  maxUploadMb: parseInt(process.env.MAX_UPLOAD_MB || '25', 10),
  vapidSubject: process.env.VAPID_SUBJECT || 'mailto:taskdock@example.com',
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY || '',
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY || '',
  msClientId: process.env.MS_CLIENT_ID || '',
  msTenant: process.env.MS_TENANT || 'common',
  trustProxy: process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal',
  secureCookies: process.env.SECURE_COOKIES, // auto when undefined
};
