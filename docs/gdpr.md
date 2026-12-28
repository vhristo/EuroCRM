# GDPR Compliance

EuroCRM provides tools to help organizations meet their obligations under the EU General Data Protection Regulation (GDPR), specifically:

- **Article 15 / Right of Access** — export all data held about a contact
- **Article 17 / Right to Erasure** — anonymize all PII for a contact

---

## Overview

GDPR data requests are managed through the Settings → Privacy section of the UI, or via the `/api/gdpr/` endpoints. Requests are tracked as `DataRequest` documents so there is an audit trail for every action.

---

## Data Request Model

| Field | Type | Description |
|---|---|---|
| `id` | string | MongoDB ObjectId |
| `organizationId` | string | Owning organization |
| `type` | `export` \| `erasure` | Type of request |
| `contactId` | string | The contact this request is for |
| `contactEmail` | string | Email of the contact at time of request; redacted by an erasure |
| `status` | `pending` \| `processing` \| `completed` \| `failed` | Processing status |
| `result.downloadUrl` | string | URL to download export data (export only) |
| `result.anonymizedFields` | string[] | List of fields that were anonymized (erasure only) |
| `requestedBy` | string | User who created the request |
| `completedAt` | string (ISO 8601) | When the request was processed |
| `createdAt` | string (ISO 8601) | When the request was created |

---

## Data Export (Right of Access)

Generates a JSON package of all data held about a specific contact.

### What is exported

The export includes:

| Section | Contents |
|---|---|
| `contact` | Complete contact record (all fields including custom fields) |
| `deals` | All deals linked to the contact |
| `activities` | All activities linked to the contact or to those deals |
| `leads` | Leads with the person's address, including the one the contact was converted from |
| `emails` | Individual emails sent to the person, and automatic emails to colleagues about them: content, status, and opens and clicks with IP address and browser |
| `campaigns` | Campaigns the person was a recipient of: name, subject, status, and when it was sent, opened, clicked or unsubscribed from |
| `campaignSubscriptions` | Each known address, and when it unsubscribed from campaigns and automatic emails (`null` if it did not) |
| `dataRequests` | Earlier exports and erasure requests, with dates |

The export and the [erasure](#on-other-records) use the same rules to decide which records belong to the person.

**Review the file before handing it over.** Notes and activities can mention other people. Not included:

- other contacts with the same address, which are separate records; export them too if they are the same person
- the body of campaigns, of which only the subject is listed
- webhook delivery logs, which hold copies of the records above and are deleted after 30 days

The export is scoped to the requesting organization — cross-organization data is never included.

Internal MongoDB fields (`__v`) are stripped from the export.

### Export format

```json
{
  "exportedAt": "2026-03-05T10:00:00.000Z",
  "contact": {
    "_id": "...",
    "firstName": "Anna",
    "lastName": "Müller",
    "email": "anna@acme.de",
    ...
  },
  "deals": [...],
  "activities": [...],
  "leads": [...],
  "emails": [...],
  "campaigns": [...],
  "campaignSubscriptions": [{ "email": "anna@acme.de", "unsubscribedAt": null }],
  "dataRequests": [...]
}
```

### Creating an export request

```
POST /api/gdpr/request
{
  "type": "export",
  "contactId": "<contactId>"
}
```

**Required role:** admin or manager

### Downloading export data

```
GET /api/gdpr/requests/:id/download
```

Returns the export JSON. It is generated on every download and not stored, so downloading an old request again gives the data as it is now. The `Content-Type` is `application/json` and `Content-Disposition` triggers a download.

---

## Right to Erasure (Anonymization)

Anonymizes all personally identifiable information (PII) for a contact. This operation is **irreversible**.

### What is anonymized

#### On the Contact record

| Field | After erasure |
|---|---|
| `firstName` | `"REDACTED"` |
| `lastName` | `"REDACTED"` |
| `email` | `"redacted-<contactId>@deleted.invalid"` |
| `phone`, `company`, `jobTitle`, `address`, `city`, `country`, `notes` | `null` |
| `tags` | `[]` (empty array) |
| `customFields` | `{}` |

#### Fields preserved

Business-relevant non-PII fields are preserved to maintain audit integrity:

| Field | Reason |
|---|---|
| `_id` | Record identity |
| `organizationId` | Org scoping |
| `ownerId` | Assignment record |
| `currency` | Business configuration |

#### On other records

Records count as the person's when they are linked to the contact, or when they carry an email address the contact has or had and do not belong to another contact.

| Record | What happens |
|---|---|
| Linked deals | Unlinked. The person's name, email address and phone number are replaced with `[redacted]` in the title, notes, lost reason and text custom fields |
| Linked activities | Unlinked, `description` replaced. The person's details are replaced in the `subject` |
| Other activities on those deals | The person's details are replaced in `subject` and `description` |
| Leads | Anonymized like the contact, including the lead the contact was converted from |
| Sent emails | Address, subject and content redacted. IP addresses, browser details and clicked links are removed; only the times of opens and clicks remain |
| Campaign recipients | Address redacted, statistics kept. A campaign still being sent skips the person |
| Earlier data requests | Address redacted. Copies of exports stored by older versions are deleted |
| Webhook delivery logs | Deleted when they concern any of the records above |

### What is not erased

- **Other contacts with the same address.** They are separate records. The response reports how many there are (`sameAddressContacts`) so they can be erased too.
- **Free text in other words.** Only the person's name, addresses and phone number are recognised, and only in linked deals and activities. Check their notes by hand.
- **Contacts that were already deleted.** Erasure needs the contact, so erase instead of deleting.
- **Backups.** The [daily ones](./backups.md) are removed after 14 days by default, those made by hand and before a restore only when you delete them. After restoring a backup, repeat the erasures made since.
- **Systems that received the data** through webhooks, the API or exports.

### Repeating an erasure

An erasure can be run again on the same contact. This finishes one that failed partway. It also cleans up contacts erased by older versions, which left data in emails, leads, campaigns and exports. For those, the name can no longer be found in deal and activity texts.

#### Campaign unsubscribes

If the address unsubscribed from campaigns and automatic emails, that entry is kept so the person is not emailed again if they are re-imported. It holds a hash of the address, not the address itself.

### Two-step confirmation

Erasure requires explicit confirmation to prevent accidental execution.

**Step 1 — Create the request:**

```
POST /api/gdpr/request
{
  "type": "erasure",
  "contactId": "<contactId>"
}
```

**Required role:** admin only

**Step 2 — Confirm the erasure:**

```
POST /api/gdpr/requests/:id/confirm
{
  "confirmation": "DELETE"
}
```

The `confirmation` field must be the literal string `"DELETE"` (uppercase). Any other value returns HTTP 400.

Only after confirmation is the anonymization actually executed.

---

## Role Requirements

| Operation | Required role |
|---|---|
| Create export request | admin or manager |
| Download export data | admin or manager |
| Create erasure request | admin only |
| Confirm erasure | admin only |
| View request history | admin or manager |

---

## Audit Trail

Every data request (export or erasure) is stored permanently as a `DataRequest` document. This provides a complete audit record of:

- Who requested the action (`requestedBy`)
- Which contact was affected (`contactId`; `contactEmail` is redacted once the contact is erased)
- When the request was created and completed
- The outcome (`status`, `result.anonymizedFields`)

---

## Data Retention

Execution logs for [workflows](./features/automations.md) are automatically deleted after 90 days via a MongoDB TTL index. All other records (contacts, deals, activities, data requests) have no automatic deletion.

---

## API Routes (Internal)

| Method | Path | Description |
|---|---|---|
| POST | `/api/gdpr/request` | Create a data request (export or erasure) |
| GET | `/api/gdpr/requests` | List data requests |
| GET | `/api/gdpr/requests/:id` | Get a data request |
| POST | `/api/gdpr/requests/:id/confirm` | Confirm and execute an erasure request |
| GET | `/api/gdpr/requests/:id/download` | Download export data |

---

## Related

- [Contacts](./features/contacts.md) — GDPR applies to contact personal data
- [Auth](./auth.md) — role-based access controls for GDPR operations
- [Settings](./features/settings.md#gdpr--privacy) — GDPR UI in settings
