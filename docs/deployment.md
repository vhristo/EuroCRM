# Deployment Guide

This guide covers deploying EuroCRM in both development and production environments.

---

## Environment Variables Reference

All variables must be set before starting the application. Copy `.env.example` to `.env` and fill in all values.

### Application

| Variable | Required | Default | Description |
|---|---|---|---|
| `NODE_ENV` | No | `development` | Set to `production` for production deployments |
| `NEXT_PUBLIC_APP_URL` | Yes | `http://localhost:3000` | Publicly accessible URL of the application. Used in email tracking links and embed codes. Must not have a trailing slash. |
| `DOMAIN` | No | — | Production with Docker only. Your domain without `https://`, such as `crm.example.com`. Turns on [HTTPS](#https) and sets `NEXT_PUBLIC_APP_URL` to `https://` plus the domain. |
| `NEXT_PUBLIC_APP_NAME` | No | `EuroCRM` | Application name shown in the UI and emails |
| `REGISTRATION` | No | `open` | `closed`: new people can only join [by invitation](./auth.md#closed-registration). Recommended if EuroCRM is only for your own team |

### MongoDB

| Variable | Required | Description |
|---|---|---|
| `MONGODB_URI` | Yes | Full MongoDB connection string including credentials, host, port, and database name. Example: `mongodb://admin:password@mongo:27017/eurocrm?authSource=admin` |
| `MONGO_USER` | Yes (Docker) | MongoDB root username — used by the Docker Compose `mongo` service |
| `MONGO_PASS` | Yes (Docker) | MongoDB root password — used by the Docker Compose `mongo` service |

### JWT Secrets

| Variable | Required | Default | Description |
|---|---|---|---|
| `JWT_SECRET` | Yes | — | Secret for signing access tokens. **Minimum 32 characters.** Use a cryptographically random string. |
| `JWT_REFRESH_SECRET` | Yes | — | Secret for signing refresh tokens. **Minimum 32 characters.** Must be different from `JWT_SECRET`. |
| `JWT_ACCESS_EXPIRY` | No | `15m` | Access token lifetime. Accepts formats like `15m`, `1h`, `2d`. |
| `JWT_REFRESH_EXPIRY` | No | `7d` | Refresh token lifetime. Accepts formats like `7d`, `30d`. |

### Encryption

| Variable | Required | Description |
|---|---|---|
| `ENCRYPTION_KEY` | Yes (if using email) | AES-256-GCM encryption key for storing SMTP passwords. **Must be exactly 32 characters.** Generate with: `openssl rand -base64 24 \| head -c 32` |

If `ENCRYPTION_KEY` is not set, the application will start but creating or using email configurations will fail at runtime.

### Mail server for accounts

EuroCRM needs a mail server of its own for **Forgot password?**. Without it, that link is hidden, and people who forget their password cannot get back in.

| Variable | Required | Default | Description |
|---|---|---|---|
| `SMTP_HOST` | For password links | — | The mail server, such as `smtp.example.com` |
| `SMTP_PORT` | No | `587` | `465` encrypts the connection from the start. On other ports it is encrypted if the server offers it |
| `SMTP_USER`, `SMTP_PASS` | If the server asks for them | — | The login |
| `SMTP_FROM` | For password links | — | The sender, such as `EuroCRM <no-reply@example.com>` |

The mail servers that companies enter in **Settings** are not used for this. An account can belong to several companies, and the admin of one could read the link in the emails it sends.

---

## Generating Secrets

```bash
# Generate JWT_SECRET (32+ characters)
openssl rand -base64 32

# Generate JWT_REFRESH_SECRET
openssl rand -base64 32

# Generate ENCRYPTION_KEY (exactly 32 characters)
openssl rand -base64 24 | head -c 32
```

Or using Node.js:

```javascript
require('crypto').randomBytes(32).toString('base64')
```

---

## Development with Docker

The development setup provides hot reload for Next.js, local MongoDB, and runs without Caddy.

### Setup

1. Copy the example env file:

   ```bash
   cp .env.example .env
   ```

2. Edit `.env` with your values. For local dev, the defaults work for most fields except the secrets:

   ```env
   NODE_ENV=development
   NEXT_PUBLIC_APP_URL=http://localhost:3000
   MONGODB_URI=mongodb://admin:changeme@mongo:27017/eurocrm?authSource=admin
   MONGO_USER=admin
   MONGO_PASS=changeme
   JWT_SECRET=dev_jwt_secret_at_least_32_characters_long
   JWT_REFRESH_SECRET=dev_refresh_secret_at_least_32_chars_long
   JWT_ACCESS_EXPIRY=15m
   JWT_REFRESH_EXPIRY=7d
   ENCRYPTION_KEY=devkey1234567890123456789012345
   ```

3. Start all services:

   ```bash
   docker compose -f docker-compose.dev.yml up --build
   ```

### Services (dev)

| Service | Container | Port | Description |
|---|---|---|---|
| `app` | `eurocrm-app-dev` | 3000 | Next.js dev server with hot reload |
| `mongo` | `eurocrm-mongo-dev` | 27017 | MongoDB 9 with healthcheck |

The app mounts the project directory as a volume so changes are reflected immediately without rebuilding.

---

## Production with Docker

The production setup includes [Caddy](https://caddyserver.com) as a reverse proxy, which also takes care of HTTPS.

### Setup

1. Set all environment variables (see above). **Do not use default/example values for secrets in production.** Compose refuses to start until `MONGO_PASS` and `ENCRYPTION_KEY` are set. For anything other than trying it out on `localhost`, set `DOMAIN` too (see [HTTPS](#https)).

2. Build and start:

   ```bash
   docker compose up --build -d
   ```

### Services (production)

| Service | Container | Port | Description |
|---|---|---|---|
| `app` | `eurocrm-app` | 3000 (this machine only) | Next.js production build |
| `mongo` | `eurocrm-mongo` | 27017 (internal only) | MongoDB 9 |
| `caddy` | `eurocrm-caddy` | 80, 443 | Reverse proxy with automatic HTTPS |
| `backup` | `eurocrm-backup` | — | Copies the database every day, see [Backups](./backups.md) |

Traffic flows: browser → caddy:443 → app:3000

### HTTPS

1. Point the DNS record of your domain at the server.
2. Open ports 80 and 443 in the server's firewall.
3. Set the domain in `.env`, without `https://`, and start the containers:

   ```env
   DOMAIN=crm.example.com
   ```

   ```bash
   docker compose up --build -d
   ```

Caddy gets a certificate from Let's Encrypt or ZeroSSL within about a minute, renews it, and redirects http to https. If that does not work, `docker logs eurocrm-caddy` shows why; usually the DNS record or the firewall. The certificates are kept in the `caddy_data` volume.

Browsers remember for a year that the domain uses HTTPS, so do not go back to http on it.

**Without a domain**, Caddy serves plain http on port 80. That only works properly on `localhost`: on any other address, browsers drop the session cookie, so people are signed out when they reload the page.

**If something else already provides HTTPS** and uses these ports, leave out Caddy with `docker compose up --build -d app backup`, forward to `127.0.0.1:3000`, and set `NEXT_PUBLIC_APP_URL` instead of `DOMAIN`. Your proxy must set `X-Forwarded-For` to the visitor's address: the [limit on wrong passwords](./auth.md#wrong-passwords) depends on it. The included Caddyfile is not made for another service in front of it, such as a CDN: all visitors would then count as one, and share the limit.

The configuration is in `docker/Caddyfile`.

### Campaign sending

Campaigns are sent by a background worker inside the `app` process, so there is no extra service to run. The app must run as a long-lived server; serverless hosting does not work. Several `app` containers can share one database. See [Campaigns](./features/campaigns.md#sending).

### Upgrading from MongoDB 7

MongoDB 9 refuses to start on a data volume created by version 7: the data must pass through 8.0 first. New installations can skip this.

Take a backup before you start. An installation that still uses MongoDB 7 has no [daily backups](./backups.md) yet, so do it by hand, and check that the folder `mongo-backup` is not empty:

```bash
docker exec eurocrm-mongo sh -c 'mongodump --db eurocrm --out /tmp/backup \
  -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin'
docker cp eurocrm-mongo:/tmp/backup ./mongo-backup
```

The commands on this page take the login from the container, so they work when it is only set in `.env`. For the development stack, add `-f docker-compose.dev.yml` to each `docker compose` command and use the container `eurocrm-mongo-dev`.

```bash
docker compose stop app

# 1. Start 8.0 on the existing volume and commit the data to the 8.0 format
MONGO_VERSION=8.0 docker compose up -d --wait mongo
docker exec eurocrm-mongo sh -c 'mongosh --quiet \
  -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" \
  --eval "db.adminCommand({ setFeatureCompatibilityVersion: \"8.0\", confirm: true })"'

# 2. Start 9.0, then the app
docker compose up -d --wait mongo
docker compose up --build -d --remove-orphans
```

Once you are happy with 9.0, enable its new features. Afterwards you can no longer go back to 8.0 without a backup:

```bash
docker exec eurocrm-mongo sh -c 'mongosh --quiet \
  -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" \
  --eval "db.adminCommand({ setFeatureCompatibilityVersion: \"9.0\", confirm: true })"'
```

### MongoDB persistence

MongoDB data is stored in a named volume `mongo_data` which persists across container restarts. `docker compose down -v` deletes it.

The database is backed up every day into the folder `backups`. [Backups](./backups.md) explains how to restore one, and how to keep copies somewhere else.

---

## Running without Docker

### Prerequisites

- Node.js 20.19+
- pnpm
- MongoDB 9 running locally or remotely

### Setup

```bash
pnpm install
cp .env.example .env.local
# Edit .env.local with all required values

pnpm build
pnpm start
```

The application will listen on port 3000 by default.

---

## First-Time Setup

After starting the application for the first time:

1. Navigate to `https://your-domain.com/register`
2. Create the first account — this user becomes the organization admin. Do this right away: until then, anyone who finds the page can, even with `REGISTRATION=closed`
3. Log in and configure:
   - **Settings → Pipelines**: Create your sales pipeline with stages
   - **Settings → Email**: Configure SMTP if you want to send emails
   - **Settings → API Keys**: Create API keys for integrations (if needed)
   - **Settings → Webhooks**: Register webhook endpoints (if needed)

---

## Health Check

MongoDB has a built-in healthcheck in the Docker Compose configuration:

```yaml
healthcheck:
  test: ['CMD', 'mongosh', '--eval', 'db.adminCommand("ping")']
  interval: 10s
  timeout: 5s
  retries: 5
  start_period: 20s
```

The Next.js app will not start until MongoDB is healthy.

---

## Production Checklist

Before going live:

- [ ] Set strong, unique values for `JWT_SECRET`, `JWT_REFRESH_SECRET`, and `ENCRYPTION_KEY`
- [ ] Set `NODE_ENV=production`
- [ ] Set `REGISTRATION=closed`, unless anyone may create an account and a company
- [ ] Without `DOMAIN`: set `NEXT_PUBLIC_APP_URL` to the public address (used in email tracking links)
- [ ] Set `DOMAIN` to turn on [HTTPS](#https), or provide HTTPS another way
- [ ] Set MongoDB password to something strong (not `changeme`)
- [ ] Enable MongoDB authentication (`authSource=admin` in connection string)
- [ ] Copy the [backups](./backups.md) to another place, and try to restore one
- [ ] Review and restrict MongoDB network access (should not be publicly accessible)
- [ ] Configure SMTP for email sending
- [ ] Test SMTP with "Test Connection" in Settings → Email

---

## Updating

```bash
# Make a backup
docker compose exec backup backup now

# Pull latest code
git pull

# Rebuild containers. --remove-orphans removes those an update no longer uses
docker compose up --build -d --remove-orphans

# Or for dev:
docker compose -f docker-compose.dev.yml up --build
```

Older versions used nginx instead of Caddy. Without `--remove-orphans`, the old nginx container keeps port 80 and Caddy cannot start. Changes you made to `docker/nginx.conf` have to be moved to `docker/Caddyfile`.

There is no database migration tooling — Mongoose applies schema changes when documents are next read or written. Index changes may require a one-time `db.collection.reIndex()` in the MongoDB shell.

---

## Logs

```bash
# View app logs
docker logs eurocrm-app -f

# View Caddy logs (certificates)
docker logs eurocrm-caddy -f

# View MongoDB logs
docker logs eurocrm-mongo -f

# Dev:
docker logs eurocrm-app-dev -f
```

---

## Related

- [Backups](./backups.md) — what is saved, and how to restore it
- [Authentication](./auth.md) — JWT and encryption key requirements
- [Email](./features/email.md) — SMTP configuration
- [Settings](./features/settings.md) — post-deployment configuration


---

## Database migrations

This project has no migration framework. The one migration that exists,
`scripts/migrate-memberships.js`, backfills organization memberships for users
created before multi-company support.

It is additive and idempotent, and the pre-multi-company code reads nothing it
writes — so run it **before** deploying the new image, while the old one is still
serving traffic. It must be run with `mongosh`, not `node`: the production image
is a Next.js standalone build with no source tree and no full `node_modules`.

See [scripts/README.md](../scripts/README.md) for the exact invocation.
