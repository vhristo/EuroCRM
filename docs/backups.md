# Backups

The production setup with Docker (`docker-compose.yml`) copies the database every day into the folder `backups` next to `docker-compose.yml`, and keeps the last 14 copies. It needs no configuration.

**These copies are on the same computer as the database.** They help when somebody deletes the wrong thing, but not when the disk fails or the server is gone. For that, [copy them somewhere else](#copy-them-somewhere-else).

---

## What you need to keep

| | Why |
|---|---|
| The files in `backups` | All data in EuroCRM |
| The `.env` file | Not part of the backups. Without the same `ENCRYPTION_KEY`, the mail server passwords from **Settings** cannot be read and have to be entered again |

Keep the two apart if you can: together they give access to everything.

---

## Settings

In `.env`, both optional:

| Variable | Default | Description |
|---|---|---|
| `BACKUP_DIR` | `./backups` | Where the files go. Use a full path, such as `/mnt/backups/eurocrm` |
| `BACKUP_KEEP` | `14` | How many daily backups to keep |

Apply changes with `docker compose up -d`.

---

## How it works

- The first backup is made when the container starts, then one per day, soon after midnight UTC. If the server was off at that time, it is made when it is back.
- A backup that fails is tried again every 10 minutes. Old ones are only removed after a new one worked.
- `docker ps` shows `eurocrm-backup` as `unhealthy` when the last daily backup is more than 26 hours old. `docker logs eurocrm-backup` shows why.
- People can keep working during a backup. What they change in those seconds may or may not be in it.

```bash
docker compose exec backup backup list
docker compose exec backup backup now     # for example before an update
```

Backups made with `now` are called `manual-…`. They are never removed automatically, so delete them when you no longer need them.

---

## Copy them somewhere else

Use whatever you have, such as `rsync` to another server or a synced folder. For example, every night at 4:00, in the crontab of root (`sudo crontab -e`):

```
0 4 * * * rsync -a /path/to/EuroCRM/backups/ user@other-server:eurocrm-backups/
```

- On Linux, only root can read the files, because they contain everybody's personal data. Protect the copies too.
- With `--delete`, `rsync` would also delete files on the other side that are gone here. Without it, remove old copies there yourself.

---

## Restoring

**This replaces all current data**, for all companies in this installation.

```bash
docker compose exec backup backup list
docker compose stop app
docker compose exec backup backup restore daily-2026-12-28
docker compose start app
```

The backup is first restored into a separate database, to see that it works. The current data is saved too, as `before-restore-…`, so you can go back. Then the data is replaced. That needs free disk space for a second copy of the data.

Afterwards:

- **Campaigns that were being sent are paused**, and those whose time has passed are drafts again. Webhook events that were waiting are not sent. They may have gone out after the backup was made, and nobody should get them twice. If you continue a campaign, everyone who was still waiting at the time of the backup gets it.
- **Repeat erasures and unsubscribes** from after the backup (see [GDPR](./gdpr.md)). People who were erased since are back, and people who unsubscribed since would get emails again.
- Passwords, roles and team members are as they were at the time of the backup. Some people have to sign in again.

### On a new server

1. Get the code and put your old `.env` file next to `docker-compose.yml`.
2. Copy the backup into the folder `backups`.
3. Run `docker compose up --build -d`, then restore as above.

### Practise it

Try this once on another computer before you need it. Without `DOMAIN` and `SMTP_HOST` in the `.env` file there, it runs on `http://localhost`. Active automations and campaigns can still send emails to real people from it, so disconnect it from the internet while it is running, or do not start the app and only check that the restore works.

---

## Limits

- The backup covers the MongoDB database, which is where EuroCRM keeps everything. The HTTPS certificates are not included, because Caddy gets new ones.
- It is a copy once a day. In the worst case, the work since the last one is lost.
- The setup for development (`docker-compose.dev.yml`), the image from Docker Hub on its own, and a MongoDB elsewhere are not backed up. Use `mongodump`, or the backups of your provider.

---

## Related

- [Deployment](./deployment.md)
- [GDPR](./gdpr.md)
