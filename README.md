# TaskDock

A self-hosted replacement for Microsoft To Do. It runs in one Docker container and installs as an app on iPhone, Android, Windows, Mac and Linux. Reminders arrive as real push notifications, including on iPhone. It imports everything from Microsoft To Do and backs itself up every night.

---

## What it does

| To Do feature | TaskDock |
|---|---|
| My Day (resets daily) and Suggestions (overdue, due today, upcoming, earlier in My Day, recently added) | ✅ |
| Smart lists: Important, Planned (grouped Earlier / Today / Tomorrow / This week / Later), Assigned to me, All, Completed; each can be shown or hidden | ✅ |
| Lists with emoji and colour themes; groups of lists; drag to reorder, or drag a list into a group | ✅ |
| Tasks: steps, notes, due date, reminder, repeat (daily, weekdays, weekly on chosen days, monthly, yearly, every *N*), categories, file attachments | ✅ |
| Completing a repeating task creates the next one, with its steps reset | ✅ |
| Star / Important, with an option to move starred tasks to the top | ✅ |
| Sort by importance, due date, added to My Day, alphabetical or creation date, ascending or descending; manual drag order | ✅ |
| Show or hide completed tasks, plus a collapsible Completed section | ✅ |
| Search across titles, notes, steps and categories | ✅ |
| Shared lists and assigning tasks to people (other accounts on your server) | ✅ |
| Right-click / long-press menus, move task to another list, promote a step to a task, print a list | ✅ |
| Reminder notifications on desktop and mobile, with **Complete** and **Snooze** buttons on desktop and Android | ✅ |
| Works offline: changes queue on the device and sync when you reconnect | ✅ |
| Live sync between open devices | ✅ |
| Light and dark themes, completion sound, keyboard shortcuts | ✅ |
| Import from Microsoft To Do (lists, tasks, steps, notes, dates, reminders, repeats, categories, links, files) | ✅ |
| Nightly backups, download, one-click restore, per-user JSON export | ✅ |
| Flagged email from Outlook, Planner tasks, Cortana / Microsoft 365 integration | ❌ (Microsoft-only services) |

---

## Quick start

```bash
# on your Docker host (Ubuntu, Proxmox LXC/VM, NAS…)
unzip taskdock.zip && cd taskdock          # or git clone your copy
cp .env.example .env && nano .env          # set TZ and VAPID_SUBJECT at least
docker compose up -d --build
```

Open `http://<host>:8080` and create the first account. It becomes the admin. Once your household has accounts, turn off sign-ups in **Settings → Server & backups**.

> **HTTPS is required** for installing the app and for notifications (this is a browser rule, and iPhone is strict about it). Over plain `http://` on your LAN, everything else works. Set up HTTPS next.

---

## HTTPS (required for iPhone notifications)

Pick one option:

**A. Cloudflare Tunnel.** This is the easiest if your domain is on Cloudflare, and it gives you access from anywhere without opening ports.
1. Cloudflare dashboard → Zero Trust → Networks → Tunnels → **Create a tunnel** (cloudflared). Copy the token.
2. Add a **Public hostname**, for example `todo.yourdomain.net`, with service `http://taskdock:8080`.
3. Put the token in `.env` as `CLOUDFLARE_TUNNEL_TOKEN=…`, then run `docker compose --profile tunnel up -d`.
4. Optional: put Cloudflare Access in front of it for an extra login layer. Allow the path `/api/*` through, or use a service token, so that push and sync keep working.

**B. Your existing reverse proxy** (Nginx Proxy Manager, Caddy, Traefik, nginx) with a trusted certificate pointing to `http://<host>:8080`.
- Live sync uses Server-Sent Events, so **turn off response buffering** for `/api/events`. On nginx: `proxy_buffering off; proxy_read_timeout 1h;`. Caddy works without changes.
- Pass `X-Forwarded-Proto` so the server sets secure cookies.

A self-signed certificate won't work on iPhone. Use a real certificate (Let's Encrypt, or Cloudflare).

Push delivery goes **server → Apple/Google/Microsoft → device**. Your phone gets reminders anywhere, as long as the server has outbound internet. The phone only needs to reach the server to open the app.

---

## Install the app and turn on notifications

**iPhone / iPad** (iOS 16.4 or later)
1. Open your TaskDock URL in **Safari** → tap **Share** → **Add to Home Screen**.
2. Open TaskDock **from the Home Screen icon** and sign in. The Home Screen app keeps its own sign-in, separate from Safari.
3. Go to **Settings → Notifications → Turn on for this device**, allow the prompt, then tap **Send test**.

If reminders stop arriving: check iOS Settings → Notifications → TaskDock, check that no Focus mode is blocking it, and make sure `VAPID_SUBJECT` in `.env` is a real-looking `mailto:` address. Apple rejects `localhost` addresses.

**Android**: in Chrome, use the menu → **Install app**, then turn on notifications in Settings → Notifications.

**Windows / Mac / Linux**: in Edge or Chrome, click the install icon in the address bar, or go to Settings → About → Install. Then turn on notifications. Reminders show in the Windows notification centre, with Complete and Snooze buttons.

Every device you turn on is listed under Settings → Notifications, and you can remove any of them there.

---

## Import from Microsoft To Do

Microsoft is retiring the To Do apps and has said it will publish an export tool, but no format has been announced yet. TaskDock reads your data **directly from Microsoft Graph**, which works today. It also saves a full raw copy of the Microsoft data next to your backups (`ms-todo-export-*.json`) so you keep it whatever happens.

### 1. Create an Application (client) ID (one time, about 2 minutes, free)
1. Go to <https://entra.microsoft.com> (or portal.azure.com → *Microsoft Entra ID*) and sign in with your Microsoft account.
2. Go to **App registrations → New registration**.
   - Name: `TaskDock import`
   - Supported account types: **Accounts in any organizational directory and personal Microsoft accounts**
   - Redirect URI: leave empty → **Register**
3. Go to **Authentication** → *Advanced settings* → set **Allow public client flows** to **Yes** → **Save**.
4. Go to **API permissions → Add a permission → Microsoft Graph → Delegated → `Tasks.Read`** → Add.
5. Copy the **Application (client) ID** from the Overview page.

### 2a. Import inside the app (recommended)
**Settings → Import & export**: paste the client ID, choose the account type, then click **Import from Microsoft**. Open the link it shows, enter the code and sign in. The import then runs on the server and shows progress. You can run it again safely, because tasks that were already imported are skipped. To skip the paste step for everyone, set `MS_CLIENT_ID` in `.env`.

### 2b. Or export with PowerShell, then import the file
```powershell
.\scripts\Export-MSToDo.ps1 -ClientId <your-client-id>
# options: -Tenant consumers|organizations  -OutFile D:\Backups\todo.json  -SkipAttachments
```
Then go to **Settings → Import & export → Choose file…** and select the JSON. It works in Windows PowerShell 5.1 and in PowerShell 7, with no modules needed.

**What carries over:** lists (the emoji in a list name becomes the list's icon; your default "Tasks" list merges into TaskDock's), tasks, completed state and date, importance, due dates, reminders (only future ones will fire), repeat rules, categories, steps, notes (HTML is converted to text), linked resources (added to notes), and attached files.
**What doesn't:** My Day membership (Microsoft doesn't expose it), sharing (re-share in TaskDock), and flagged emails.

CSV import is also supported. Use columns such as `List, Title, Notes, Due, Completed, Important, Reminder, Categories`.

---

## Backups and restore

- **Automatic:** every day at `BACKUP_TIME` (default 03:00 local). The last `BACKUP_KEEP` backups are kept (default 14). Manual and pre-restore backups are kept for 90 days.
- Each backup is a single `taskdock-YYYYMMDD-HHMMSS-*.tar.gz`. It contains a consistent snapshot of the database plus every attached file.
- **Admin UI:** Settings → Server & backups → *Back up now*, download, restore with one click, delete, or *Restore from file…* (upload a backup from another machine). Before any restore, a safety backup of the current data is taken automatically.
- **To keep backups off the server**, map a NAS folder in `docker-compose.yml` (`/mnt/nas/backups/taskdock:/backups`) and set `BACKUP_DIR=/backups`.
- **Per-user export:** Settings → Import & export → *Export my data*. This produces a portable JSON with files embedded, and it can be imported on any TaskDock server.
- **Manual restore from the command line** (for example, after a disk failure):
  ```bash
  docker compose down
  mkdir -p data && tar -xzf taskdock-20270101-030000-scheduled.tar.gz -C data
  rm -f data/taskdock.db-wal data/taskdock.db-shm data/backup.json
  docker compose up -d
  ```

---

## Updating

```bash
./update.sh
```
This takes a backup, pulls the latest source (if you're using git), rebuilds the image and restarts the container. Your data in `./data` is never touched by an update.
- **Database changes are automatic.** Migrations are versioned and run on startup. A full copy of the database (`pre-migration-*.db`) is saved first.
- **Open apps update themselves.** Each release ships a new service worker, and open apps show a "new version is ready — Reload" banner.

### Publishing your own image (optional)
Push this folder to a GitHub repository. The included workflow (`.github/workflows/docker.yml`) runs the tests and publishes a multi-arch image (x86 and ARM) to `ghcr.io/<you>/taskdock` on every push to `main` and on every tag `v1.2.3`. In `docker-compose.yml`, swap `build: .` for `image: ghcr.io/<you>/taskdock:latest`. After that, `./update.sh` (or Watchtower) pulls new releases.

To release a new version: bump `"version"` in `package.json`, commit, then run `git tag v1.0.1 && git push --tags`.

---

## Configuration (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `TZ` | `America/Denver` | Local time zone for scheduled backups and logs |
| `VAPID_SUBJECT` | `mailto:taskdock@example.com` | Contact sent to push services. **Set your email.** |
| `ALLOW_REGISTRATION` | `true` | Allow sign-ups. The first account is always allowed. Can also be changed in the UI |
| `BACKUP_TIME` | `03:00` | Daily backup time, or `off` |
| `BACKUP_KEEP` | `14` | Scheduled backups to keep |
| `BACKUP_DIR` | `/data/backups` | Where backups are written |
| `MS_CLIENT_ID` / `MS_TENANT` | – / `common` | Microsoft To Do import |
| `MAX_UPLOAD_MB` | `25` | Attachment size limit |
| `PUID` / `PGID` | `1000` | User and group that own the data folder |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | auto | Push keys. They are generated on first run and stored in the database, so you only set these to pin them |
| `TRUST_PROXY` | private ranges | Which proxies to trust for `X-Forwarded-*` |
| `SECURE_COOKIES` | auto | Force secure cookies on or off |

All data lives in `./data`: `taskdock.db`, `attachments/` and `backups/`.

---

## Keyboard shortcuts
`Ctrl/⌘+N` new task · `Ctrl/⌘+F` search · `Ctrl/⌘+D` add/remove from My Day · `Ctrl/⌘+T` complete · `Esc` close details · double-click a list title to rename it · right-click anything for more options.

## Development
```bash
npm install
npm start            # http://localhost:8080  (DATA_DIR defaults to ./data)
npm test             # end-to-end API test: auth, import, repeats, sharing, offline replay, reminders, backup/restore
```
The server uses Node 22, Express 5, SQLite (better-sqlite3) and web-push. The frontend has no build step: Preact + htm (vendored) in `public/`.
