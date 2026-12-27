# Campaigns

Campaigns send bulk emails to a filtered list of contacts. Each campaign has a subject, an HTML body with optional merge tags, and a recipient filter that selects contacts by tag, owner, or country.

---

## Campaign Lifecycle

```
draft  →  sending  →  sent
  ↓ ↑        ↑ ↓
scheduled ───┘ paused  →  sending (resume)
```

| Status | Meaning |
|---|---|
| `draft` | Being composed; not yet sent |
| `scheduled` | Starts by itself at `scheduledAt` (see [Scheduling](#scheduling)) |
| `sending` | Being sent by the background worker |
| `sent` | All recipients have been processed |
| `paused` | Paused by a user, or by the worker after a mail server problem (see `lastError`) |

---

## Campaign Data Model

| Field | Type | Constraints | Description |
|---|---|---|---|
| `id` | string | — | MongoDB ObjectId |
| `organizationId` | string | — | Owning organization |
| `name` | string | Required, max 200, trimmed | Internal campaign name |
| `subject` | string | Required, max 500, trimmed | Email subject line (supports merge tags) |
| `htmlBody` | string | Required | HTML email body (supports merge tags) |
| `textBody` | string | Optional | Plain-text fallback (supports merge tags) |
| `recipientFilter` | object | — | Filter defining which contacts receive this campaign |
| `status` | string (enum) | Default `draft` | Campaign status |
| `scheduledAt` | string (ISO 8601) | — | When a `scheduled` campaign starts. Set through the schedule endpoint only |
| `stats` | Stats object | — | Delivery statistics |
| `lastError` | string | Optional | Why sending was paused, is being retried, or did not start as scheduled |
| `createdBy` | string | — | User who created the campaign |
| `createdAt` | string (ISO 8601) | — | Creation timestamp |
| `updatedAt` | string (ISO 8601) | — | Last update timestamp |

### Recipient Filter

| Field | Type | Description |
|---|---|---|
| `tags` | string[] (max 20) | Include contacts with any of these tags |
| `ownerId` | string | Include only contacts owned by this user |
| `country` | string | Include only contacts from this country |

All filter fields are optional. An empty filter `{}` targets all contacts in the organization that have an email address.

Filters are ANDed together: a contact must match all specified criteria to be included.

### Stats Object

| Field | Description |
|---|---|
| `totalRecipients` | Number of contacts in the recipient list |
| `sent` | Emails successfully sent |
| `opened` | Recipients who opened the email or clicked a link in it |
| `clicked` | Recipients who clicked at least one link |
| `failed` | Emails that failed to send |
| `unsubscribed` | Recipients who unsubscribed through a link in this campaign |

---

## Merge Tags

Merge tags personalize campaign emails with contact-specific data. Supported tags:

| Tag | Resolves to |
|---|---|
| `{{firstName}}` | Contact's first name |
| `{{lastName}}` | Contact's last name |
| `{{email}}` | Contact's email address |
| `{{company}}` | Contact's company name |
| `{{unsubscribeUrl}}` | The recipient's personal [unsubscribe](#unsubscribing) address (bodies only) |

Tags that don't match a contact value are replaced with an empty string.

### Example

```html
<p>Hi {{firstName}},</p>
<p>We wanted to follow up with you at {{company}} about our latest offer.</p>
```

Merge tags work in `htmlBody`, `textBody`, and `subject`.

---

## Recipient List Building

When a campaign is sent (`POST /api/campaigns/:id/send`):

1. The recipient filter is evaluated against all contacts in the organization that have a non-empty `email` field
2. A `CampaignRecipient` document is created for each matching contact
3. `stats.totalRecipients` is updated
4. The campaign status is set to `sending`
5. Batch processing begins immediately

---

## Sending

`POST /api/campaigns/:id/send` builds the recipient list, sets the campaign to `sending` and returns `{ success, totalRecipients }` right away. A background worker does the sending.

Contacts without an email address, unsubscribed addresses and contacts whose data was erased are left out, and contacts sharing an address get one email.

### The worker

The worker (`lib/campaigns/`) starts with the server through `instrumentation.ts`. It needs no extra service: the queue is the database.

- It sends up to 3 campaigns at a time, in turns of 50 recipients each.
- A campaign is leased to one worker loop at a time, so several app containers can run side by side.
- After a restart, sending continues with the remaining recipients. If the process crashed, this can take up to 2 minutes, until the old lease expires.

It needs a long-running server process, so it does not work on serverless hosting.

### When sending fails

| Problem | What happens |
|---|---|
| Mail server unreachable | Tried again after 1 and 2 minutes, then the campaign is paused with `lastError` |
| Wrong SMTP credentials | Paused immediately with `lastError` |
| Temporary rejection (SMTP 4xx) | That recipient is tried up to 3 times, a few minutes apart |
| Permanent rejection (SMTP 5xx) or invalid address | Recipient marked `failed` |
| Connection lost in the middle of an email, or the process crashed | Recipient marked `failed`, because the email may have arrived. It is never sent again automatically |

When no recipients are left, the campaign becomes `sent`.

### Opens and clicks

Campaign emails use the same tracking endpoints as [individual emails](./email.md#open-tracking). Each recipient counts once for `opened` and once for `clicked`, however often they do either. A click also counts as an open, because many email clients block the tracking pixel.

---

## Unsubscribing

Every campaign email contains an unsubscribe link. To choose where it goes, use the `{{unsubscribeUrl}}` merge tag:

```html
<a href="{{unsubscribeUrl}}">Unsubscribe</a>
```

A body without the tag gets a short footer with the link. The emails also carry the `List-Unsubscribe` headers (RFC 8058) that mail apps such as Gmail use to show their own unsubscribe button. That button needs `NEXT_PUBLIC_APP_URL` to be a public `https://` address.

- The link opens a page with a confirmation button. Opening it changes nothing, because mail scanners follow links on their own.
- It applies to the email address across the whole organization: all future campaigns, any still being sent, and the emails that [automations](./automations.md#send_email) send to contacts and leads. Those emails contain the same link. Other organizations are not affected.
- It outlasts the contact. Deleting, re-creating or [erasing](../gdpr.md) a contact does not resubscribe the address. Only a hash of the address is stored (`EmailSuppression`).
- It does not block [individual emails](./email.md) or the automatic reply to a web form the person sends.
- Links keep working after the campaign is deleted. They are signed with `ENCRYPTION_KEY`, so changing that key breaks the links in emails already sent.

Someone who asks to be removed in another way can be unsubscribed on their contact page, which is also where a person can be resubscribed at their request.

Links in previews and test emails only show a notice.

---

## Scheduling

```
POST /api/campaigns/:id/schedule
{ "scheduledAt": "2027-01-15T08:00:00Z" }
```

The campaign becomes `scheduled`, and the worker starts it within a few seconds of that time. It can start later when the worker is busy with other campaigns. In the app, times are in the time zone of the browser.

- The recipient list is built when sending starts. Contacts added after scheduling get the email, and people who unsubscribed do not.
- A scheduled campaign cannot be edited. Cancel the schedule first (`DELETE /api/campaigns/:id/schedule`), which makes it a draft again.
- Scheduling it again changes the time. `POST /api/campaigns/:id/send` sends it right away.

The campaign goes back to `draft` with the reason in `lastError` when:

- there is no SMTP configuration, or no contact matches the filter
- the app was not running and the time passed more than 24 hours ago. After a shorter interruption, it is sent late

A wrong password or an unreachable mail server is only noticed after sending has started, and is handled [as usual](#when-sending-fails).

---

## Pausing and Resuming

```
POST /api/campaigns/:id/pause
```

Sets `status` to `paused`. An email that is already being sent is finished first.

To resume, trigger another send:

```
POST /api/campaigns/:id/send
```

This continues with the remaining `pending` recipients. Changes to the subject or body apply to them; changes to the recipient filter do not.

Campaigns that an older version left in `sending` are not picked up automatically. Pause and resume them to send to the remaining recipients.

---

## Test Emails

Send a test email to a specified address without creating recipient documents:

```
POST /api/campaigns/:id/test
{ "email": "you@example.com" }
```

The test email uses the campaign's body and subject with merge tags applied using empty fallback values. It does not affect `stats` or recipient records.

---

## Campaign Preview

Preview the campaign HTML with merge tags rendered using example values:

```
GET /api/campaigns/:id/preview
```

Returns `{ html: "..." }` with merge tags replaced by placeholder values (e.g., `{{firstName}}` → `"John"`).

---

## Recipient List Preview

Before sending, check which contacts would receive the campaign:

```
GET /api/campaigns/:id/recipients
```

Returns a paginated list of matching contacts based on the current `recipientFilter`.

---

## Validation Rules

### Create campaign

| Field | Rule |
|---|---|
| `name` | Required, max 200, trimmed |
| `subject` | Required, max 500, trimmed |
| `htmlBody` | Required, non-empty |
| `textBody` | Optional |
| `recipientFilter.tags` | Array of strings, max 20 items, each max 50 chars |
| `recipientFilter.ownerId` | Optional string |
| `recipientFilter.country` | Optional string, max 100 |

### Schedule campaign

| Field | Rule |
|---|---|
| `scheduledAt` | Required, ISO 8601 in UTC (`2027-01-15T08:00:00Z`), in the future and within a year |

---

## RBAC Notes

- Only managers and admins can create, change, delete, send, schedule, pause or test campaigns.
- Sales reps can open campaigns and see the statistics. The recipient list and the preview show contacts of the whole organization, so sales reps cannot open those.

---

## API Routes (Internal)

| Method | Path | Description |
|---|---|---|
| GET | `/api/campaigns` | List campaigns |
| POST | `/api/campaigns` | Create a campaign |
| GET | `/api/campaigns/:id` | Get a campaign |
| PUT | `/api/campaigns/:id` | Update a campaign |
| DELETE | `/api/campaigns/:id` | Delete a campaign |
| POST | `/api/campaigns/:id/send` | Start or resume sending |
| POST | `/api/campaigns/:id/schedule` | Schedule a draft, or change the time |
| DELETE | `/api/campaigns/:id/schedule` | Cancel the schedule |
| POST | `/api/campaigns/:id/pause` | Pause sending |
| POST | `/api/campaigns/:id/test` | Send a test email |
| GET, POST | `/api/public/unsubscribe/:token` | Public confirmation page; POST unsubscribes |
| GET | `/api/campaigns/:id/preview` | Preview with merge tags |
| GET | `/api/campaigns/:id/recipients` | Preview recipient list |

---

## Related

- [Email](./email.md) — SMTP configuration and individual email sending
- [Contacts](./contacts.md) — tags and owner used in recipient filters
- [Settings](./settings.md) — SMTP configuration required for sending
