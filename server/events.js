// Server-Sent Events: every open app instance keeps one connection; when data a
// user can see changes, we nudge their clients to re-sync. Cheap live sync.
const clients = new Map(); // userId -> Set<{res, clientId}>

function subscribe(userId, clientId, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  const entry = { res, clientId };
  if (!clients.has(userId)) clients.set(userId, new Set());
  clients.get(userId).add(entry);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  res.on('close', () => {
    clearInterval(ping);
    const set = clients.get(userId);
    if (set) { set.delete(entry); if (!set.size) clients.delete(userId); }
  });
}

/** Notify users that something changed. originClientId is skipped (it already knows). */
function notify(userIds, originClientId, type = 'changed') {
  for (const uid of new Set(userIds)) {
    const set = clients.get(uid);
    if (!set) continue;
    for (const c of set) {
      if (originClientId && c.clientId === originClientId) continue;
      c.res.write(`event: ${type}\ndata: {}\n\n`);
    }
  }
}

function notifyAll(type = 'changed') {
  for (const set of clients.values()) for (const c of set) c.res.write(`event: ${type}\ndata: {}\n\n`);
}

module.exports = { subscribe, notify, notifyAll };
