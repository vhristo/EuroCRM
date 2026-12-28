# Authentication and Authorization

EuroCRM uses a dual-token JWT authentication system for the web application, and API key authentication for external integrations. All data is strictly scoped to an organization.

One account can belong to several organizations. A session is always scoped to exactly one of them — the *active* organization — and switching reissues both tokens. See [Organization membership](#organization-membership).

---

## Registration

New accounts are created via:

```
POST /api/auth/register
```

Request body:

| Field | Type | Constraints |
|---|---|---|
| `email` | string | Required, valid email, lowercased |
| `password` | string | 8–128 characters |
| `firstName` | string | Required, max 100, trimmed |
| `lastName` | string | Required, max 100, trimmed |
| `organizationName` | string | Required, max 200, trimmed |

Registration creates a new `User`, a new `Organization`, and a `Membership` joining them with the `admin` role. The new organization is seeded with a default pipeline.

Email addresses are globally unique, so the same address cannot register twice. To run a second organization, create it from inside the application rather than registering again — see [Organization membership](#organization-membership).

### Closed registration

By default, anyone who can open EuroCRM can create an account and a company of their own. With `REGISTRATION=closed` in `.env`, new people can only join [by invitation](#inviting-colleagues):

- The sign-in page no longer offers to create an account, and `POST /api/auth/register` answers `403` with `code: "REGISTRATION_CLOSED"`.
- The first account of an installation is always allowed, because there is nobody yet who could invite.
- Existing accounts are not affected. Everyone who can sign in can still create more companies.
- Any value other than `open` counts as closed, so a typing mistake does not leave it open.

---

## JWT Token Flow

### Access token

- Short-lived (default 15 minutes, configurable via `JWT_ACCESS_EXPIRY`)
- Signed with `JWT_SECRET`
- Stored in Redux state **in memory only** — never in localStorage or a cookie
- Attached to every API request as: `Authorization: Bearer <accessToken>`

### Refresh token

- Long-lived (default 7 days, configurable via `JWT_REFRESH_EXPIRY`)
- Signed with `JWT_REFRESH_SECRET`
- Stored as an `HttpOnly`, `SameSite=Lax` cookie, `Secure` in production
- Scoped to `path=/api/auth`
- Carries a unique `jti`, so no two issued tokens are ever identical and rotation genuinely invalidates the previous one
- The cookie name is `refreshToken`
- JavaScript cannot read it — it is sent automatically by the browser on requests to the same origin

### Token payload (both tokens)

```json
{
  "userId": "65f3a1b2c3d4e5f6a7b8c9d2",
  "organizationId": "65f3a1b2c3d4e5f6a7b8c9d1",
  "email": "anna@acme.de",
  "role": "manager",
  "sessionVersion": 0
}
```

`organizationId` is the organization **active in this session**, and `role` is the role the user holds **in that organization** — not a global property of the account. The payload shape is identical for single- and multi-organization accounts, which is why every scoped query in the codebase reads `auth.organizationId` without caring how many organizations the user belongs to.

---

## Authentication Flow

```
1. POST /api/auth/login
   → Validates email + password
   → Resolves the active organization: the last one used, else the oldest
     membership; 403 NO_MEMBERSHIP if the account belongs to none
   → Returns { accessToken, user, organizations } in the response body
   → Sets refreshToken as an HttpOnly cookie

2. Client stores accessToken in Redux auth.accessToken (memory only)

3. RTK Query baseApi prepareHeaders attaches:
   Authorization: Bearer <accessToken>
   to every API request

4. On 401 response:
   → RTK Query re-auth interceptor calls POST /api/auth/refresh
   → Server reads refreshToken cookie, validates it, consumes it, and
     revalidates the membership for the organization named in the token
   → Returns { accessToken, user, organizations }
   → Client dispatches setSession(...) to Redux
   → Original request is retried with the new token

   The active organization is taken from the incoming refresh token, not from
   the user document. Reading it from the document would silently revert a
   switch on every refresh.

5. POST /api/auth/logout
   → Removes the refreshToken from the user's refreshTokens[] in the database
   → Clears the refreshToken cookie
   → Client dispatches clearCredentials() and resets the RTK Query cache
```

### Refresh token storage in database

Refresh tokens are hashed (SHA-256) before being stored in the user's `refreshTokens` array. This means if the database is compromised, raw refresh tokens are not exposed. Each token has an `expiresAt` date.

Rotation is single-use: the refresh route matches the incoming hash and removes it in the same atomic operation, so a token cannot be redeemed twice. Expired hashes are pruned whenever a session is issued.

### Password changes

Changing the password (`PUT /api/settings/profile`) signs the user out everywhere else. It removes all stored refresh tokens, raises the user's `sessionVersion`, and sets a new refresh cookie for the browser that made the change.

Tokens carry the `sessionVersion` they were issued for. A token with an older version cannot start a new session, so switching or creating an organization returns 401 and the client refreshes first. Access tokens are not checked against the database on other requests, so one issued before the change can still read and write data until it expires (15 minutes by default).

### Wrong passwords

After too many wrong passwords within 15 minutes, further attempts get `429` with `code: "TOO_MANY_ATTEMPTS"` and a `Retry-After` header, even with the right password. The 15 minutes start with the first wrong one, and attempts that are turned away do not make them longer.

| Counted for | Limit | Against |
|---|---|---|
| One visitor and one account | 10 | Guessing one person's password |
| One visitor, all accounts | 50 | Trying common passwords on many people |
| One account, all visitors | 50 | Guessing from many computers at once |

- This covers every place that asks for a password: signing in, changing the password, and accepting an invitation with an existing account. They all use `checkPassword()` from `lib/checkPassword.ts`; a new one must too.
- An address without an account gets the same answers after the same time.
- One visitor alone cannot lock somebody else out. Many together can, while they keep going; whoever sets a new password with "Forgot password?" gets a fresh start.
- A visitor is an IP address, or a /64 network for IPv6. People in one office usually share one. It is the last entry of `X-Forwarded-For`, so a [proxy of your own](./deployment.md#https) has to set that.
- The numbers are kept in MongoDB (`PasswordAttempts`), so they apply to all app servers together. Emails and IP addresses are only stored as keyed hashes, and are deleted after the 15 minutes.

### Forgotten passwords

```
POST /api/auth/forgot-password   { email }
POST /api/auth/reset-password    { token, password }
```

The first emails a link to `/reset-password/:token`. It needs the [mail server for accounts](./deployment.md#mail-server-for-accounts); without it, the route answers 503 and the sign-in page does not offer it.

- The answer is the same, and takes the same time, whether or not there is an account.
- A link works once and for one hour. Only a hash of its token is stored (`PasswordReset`).
- An account gets at most three links per hour. Older ones stay valid until one is used, so asking for new ones cannot lock somebody out.
- A new password ends every session, as above, and makes all other links invalid. So does changing the password in the settings.

---

## Logout

```
POST /api/auth/logout
```

No request body needed. The refresh token cookie is read, the corresponding token hash is removed from the user's database record, and the cookie is cleared.

This route is behind the middleware's `Bearer` check, so the request must carry
an `Authorization` header as well as the cookie. Without it the request is
rejected by middleware before it reaches the handler and the refresh token is
never revoked.

The client also resets the RTK Query cache on logout. Cache keys carry no
identity, so without the reset the next account to sign in on the same tab is
served the previous one's cached records.

---

## Organization membership

A user's organizations live in the `Membership` collection — one document per
(user, organization) pair, carrying the role held in that organization. A
membership document exists if and only if the user is an active member. Open
invitations are kept apart, in the `Invitation` collection.

```
POST /api/organizations    create a company and switch into it
GET  /api/organizations    the caller's companies
POST /api/auth/switch-org  make a different company active
```

`POST /api/organizations` accepts a `name` and nothing else. `plan` and
`settings` are deliberately not settable from the request body, since this is
the only route where client input reaches a fresh `Organization.create()` with
no spread-then-override to protect it.

`POST /api/auth/switch-org` verifies the caller holds a membership for the
target, then reissues both tokens scoped to it. It returns the same `403` body
whether the organization does not exist or the caller is simply not a member —
a `404` for the first case would confirm which organization ids are real. Do not
"fix" this into a `404`.

After a successful switch the client must reset the RTK Query cache. Its cache
keys are endpoint plus arguments with no identity component, so without the
reset the new session is served the previous organization's rows until each
query refetches. `hooks/useOrganizationSwitch.ts` is the single place this is
done; route every switch through it.

### Inviting colleagues

Admins manage the team under Settings → Team. Managers can look at it.

```
GET    /api/settings/members                       the team
PUT    /api/settings/members/:userId               change a role: { role }
DELETE /api/settings/members/:userId?transferTo=   remove, and hand over the records
GET    /api/settings/invitations                   open invitations
POST   /api/settings/invitations                   invite: { email, role }
DELETE /api/settings/invitations/:id               withdraw
GET    /api/public/invitations/:token              what the invitation page shows
POST   /api/public/invitations/:token              accept
```

- `POST /api/settings/invitations` returns `{ invitation, link, emailed }`. The link
  goes out through the company's own mail server. Without one, or if it refuses the
  email, `emailed` is `false` and the admin passes the link on.
- A link works once, for 7 days. Only a hash of its token is stored, so it cannot be
  shown again. Inviting the same address again makes a new link and ends the old one.
- Whoever has the link can join. Somebody new sets a name and a password. If the
  address already has an account, its password is needed.
- The email address is not verified beyond that, as at registration: an admin who
  passes a link to somebody else lets them create the account for that address.
- Admins cannot change or remove their own membership, so a company keeps an admin.
- These routes read the caller's role from the database, not from the token. Otherwise
  an admin who was just removed could invite themselves again.
- Removing a member needs `transferTo`: the member who takes over the contacts,
  deals, leads and activities, and takes their place in automations that assign
  or check the owner. API keys and automations they created keep working.

### When a membership is revoked

Removing a membership does not end the user's other sessions. On the next
refresh the server notices the membership is gone and reissues the session
scoped to another organization the user still belongs to, falling back to a
`401` only when none remain. A hard `401` would let one organization's admin
sign a user out of every other organization they belong to.

### The stale access token window

`requireAuth` is stateless and does not touch the database, so a revoked member
keeps access to an organization until their access token expires — up to
`JWT_ACCESS_EXPIRY`, 15 minutes by default. This is a deliberate trade-off: it
keeps a database round trip off all 67 scoped routes, and revocation is an
explicit administrative act against someone who was trusted moments earlier.
Role changes have always had the same lag. Lower `JWT_ACCESS_EXPIRY` to narrow
the window; closing it entirely needs a token version on the user document,
checked on every request.

### Users created before memberships existed

`resolveActiveMembership` creates a membership from the legacy
`User.organizationId` for any user that has none, then sets
`membershipsBackfilledAt` so it never runs again for that user. Without that
marker, revoking someone's last membership would simply be undone the next time
they authenticated. `User.organizationId` and `User.role` are retained and still
written at registration so that a rollback to a pre-membership build works
against a migrated database; nothing reads them.

---

## Multi-Tenant Scoping

Every MongoDB query in EuroCRM is scoped to `organizationId`. Users can only see and modify data belonging to their own organization.

```typescript
// Every query follows this pattern:
await Contact.find({ organizationId: auth.organizationId, ... })
```

The `organizationId` is read from the authenticated JWT payload — it cannot be spoofed by passing a different value in the request body. No route accepts an organization id from a client, and no validator declares the field.

---

## Roles

Roles are held per organization, on the membership rather than on the user, so the same account can be an `admin` of one organization and a `sales_rep` in another. The role in the JWT is always the role in the active organization.

Three roles are available:

| Role | Description |
|---|---|
| `admin` | Full access to all features including settings, user management, and GDPR |
| `manager` | Sales operations access — can see all org data, manage pipelines, view reports, create API keys (read only), use GDPR export |
| `sales_rep` | Individual contributor — can only see and edit their own contacts, deals, leads, and activities |

---

## Permission Matrix

| Permission | admin | manager | sales_rep |
|---|---|---|---|
| `contacts:read` | Yes | Yes | Yes (own only) |
| `contacts:write` | Yes | Yes | Yes (own only) |
| `contacts:delete` | Yes | Yes | No |
| `deals:read` | Yes | Yes | Yes (own only) |
| `deals:write` | Yes | Yes | Yes (own only) |
| `deals:delete` | Yes | Yes | No |
| `leads:read` | Yes | Yes | Yes (own only) |
| `leads:write` | Yes | Yes | Yes (own only) |
| `leads:delete` | Yes | Yes | No |
| `activities:read` | Yes | Yes | Yes (own only) |
| `activities:write` | Yes | Yes | Yes (own only) |
| `activities:delete` | Yes | Yes | No |
| `records:assign` | Yes | Yes | No |
| `reports:read` | Yes | Yes | Yes (own only) |
| `pipeline:read` | Yes | Yes | Yes |
| `pipeline:write` | Yes | Yes | No |
| `settings:read` | Yes | Yes | No |
| `settings:write` | Yes | No | No |
| `users:read` | Yes | Yes | No |
| `users:write` | Yes | No | No |
| `campaigns:read` | Yes | Yes | Yes (no recipients or preview) |
| `campaigns:write` | Yes | Yes | No |
| `web_forms:read` | Yes | Yes | Yes |
| `web_forms:write` | Yes | Yes | No |
| `workflows:read` | Yes | Yes | Yes |
| `workflows:write` | Yes | Yes | No |
| `gdpr:export` | Yes | Yes | No |
| `gdpr:erasure` | Yes | No | No |
| `api_keys:read` | Yes | Yes | No |
| `api_keys:write` | Yes | No | No |
| `webhooks:read` | Yes | Yes | No |
| `webhooks:write` | Yes | No | No |

**"own only"** means sales reps automatically have an `ownerId` filter applied to all queries — they see only records they own. For somebody else's record the API answers 404, as if it did not exist. An action the role does not allow answers 403 with `code: "INSUFFICIENT_ROLE"`.

- **Emails** have a sender instead of an owner: sales reps see the emails they sent themselves.
- **Links:** a deal, activity or email can only be linked to a contact or deal that the user can open. A link that is already there can stay when the record is edited.
- **Handing over:** `PUT /api/contacts/:id/owner`, and the same for deals and leads, gives a record to a colleague (`{ ownerId }`). Activities on it that belong to the previous owner move along. A contact and its deals are handed over separately.
- **Emails to new owners:** whoever gets a record from a colleague or an automation is told by email, with a link. Whoever takes over from a removed member gets one email with the numbers. This needs the mail server from **Settings**; nobody is told about what they did themselves. Each person gets at most 30 of these emails per hour from each app server; the rest are left out. They are not listed on the Email page.
- **API keys** have their own permissions and are not limited to one owner.

The matrix is in `lib/permissions.ts`. Routes use `requirePermission()` and `applyOwnerFilter()` from `lib/rbac.ts`; the interface hides actions with `usePermission()`:

```typescript
const denied = requirePermission(auth, 'contacts:delete')
if (denied) return denied

await Contact.findOne(applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth))
```

A changed role takes effect when the access token is renewed, after 15 minutes at most.

---

## Route Protection

The Next.js proxy (`proxy.ts`, called middleware before Next.js 16) checks authentication before a request reaches a route:

- `/login`, `/register`, `/forgot-password` and `/reset-password/*` are public (no auth required)
- `/api/auth/*` routes are public
- `/api/public/*` routes are public (web forms)
- `/api/email/track/*` routes are public (tracking pixels and redirects)
- `/api/v1/*` routes require an `X-API-Key` header (checked at edge, validated in route handlers)
- All other `/api/*` routes require an `Authorization: Bearer <token>` header
- Dashboard pages redirect to `/login` if not authenticated

---

## API Key Authentication

External integrations use API keys instead of JWTs. See [REST API](./api/rest-api.md) and [Settings — API Keys](./features/settings.md#api-keys).

API keys are authenticated via the `X-API-Key` header. The full key is hashed with SHA-256 before being looked up in the database.

Each API key has:
- A set of explicit permissions (scoped to the operations allowed)
- An optional expiry date
- A `lastUsedAt` timestamp (updated asynchronously on each use)

---

## Security Notes

- Passwords are hashed with bcrypt before storage
- Refresh tokens are hashed with SHA-256 before storage
- SMTP passwords are encrypted with AES-256-GCM (`ENCRYPTION_KEY` environment variable)
- API keys are hashed with SHA-256 before storage
- The webhook signing secret is shown only at creation and never stored in plaintext in API responses
- All cookies are `HttpOnly`, `Secure`, and `SameSite=Strict`
- HMAC-SHA256 is used to sign webhook payloads

---

## Related

- [Deployment](./deployment.md) — JWT secrets and encryption key configuration
- [REST API](./api/rest-api.md) — API key authentication for external access
- [Webhooks](./api/webhooks.md) — HMAC-SHA256 signature verification
- [GDPR](./gdpr.md) — role requirements for GDPR operations
