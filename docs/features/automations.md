# Automations (Workflows)

Workflows automate repetitive CRM tasks by reacting to events in the system. Each workflow defines a trigger, optional conditions, and one or more actions to execute.

---

## Concepts

```
[Trigger fires] → [All conditions pass?] → [Execute actions sequentially]
```

- **Trigger**: An event in the system that starts the workflow evaluation
- **Conditions**: Optional filters that must ALL pass (AND logic) for the workflow to execute
- **Actions**: Ordered list of things to do when the workflow fires
- **Execution log**: Each workflow run is recorded with per-action success/failure details

Workflows run **fire-and-forget** from the API route that triggered them. Errors in workflow execution do not affect the original API operation.

---

## Workflow Data Model

| Field | Type | Description |
|---|---|---|
| `id` | string | MongoDB ObjectId |
| `organizationId` | string | Owning organization |
| `name` | string | Workflow name (max 100 chars) |
| `description` | string | Optional description (max 500 chars) |
| `trigger` | string (enum) | The triggering event |
| `conditions` | Condition[] | Optional conditions (AND logic) |
| `actions` | Action[] | At least one action required |
| `active` | boolean | Whether this workflow is enabled |
| `executionCount` | number | Total number of times this workflow has run |
| `lastExecutedAt` | string (ISO 8601) | Last execution time |
| `createdBy` | string | User who created the workflow |
| `createdAt` | string (ISO 8601) | — |
| `updatedAt` | string (ISO 8601) | — |

---

## Available Triggers

| Trigger | Fires when... |
|---|---|
| `deal_created` | A new deal is created |
| `deal_stage_changed` | A deal is moved to a different stage |
| `deal_won` | A deal's status is set to `won` |
| `deal_lost` | A deal's status is set to `lost` |
| `contact_created` | A new contact is created |
| `lead_created` | A new lead is created in the app. Leads from web forms fire `form_submitted` instead |
| `lead_converted` | A lead is converted to a contact and deal |
| `activity_completed` | An activity is marked as done |
| `form_submitted` | A public web form is submitted (creates a lead) |

---

## Conditions

Conditions filter whether the workflow should execute for a given entity. All conditions must pass (AND logic).

### Condition Object

| Field | Type | Description |
|---|---|---|
| `field` | string | Field path on the entity (supports dot notation for nested fields) |
| `operator` | string (enum) | Comparison operator |
| `value` | string \| number \| boolean | Value to compare against (not needed for `is_set`/`is_not_set`) |

### Condition Operators

| Operator | Description |
|---|---|
| `equals` | Field value equals the condition value (loose equality) |
| `not_equals` | Field value does not equal the condition value |
| `contains` | String contains substring, or array contains value (case-insensitive for strings) |
| `greater_than` | Numeric field is greater than the value |
| `less_than` | Numeric field is less than the value |
| `is_set` | Field has a non-null, non-empty value |
| `is_not_set` | Field is null, undefined, or empty string |

### Special Field: `previousStage`

For `deal_stage_changed` triggers, use `field: "previousStage"` to match against the stage the deal moved **from**.

### Special Field: `ownerId`

The value is the ID of a user. The editor shows a list of the team, and offers only `equals` and `not_equals`. The owner is the one the record had when the event happened: an `assign_owner` action in the same or another automation does not change it.

When somebody is removed from the team, whoever takes over their records takes their place in these conditions too.

### Conditions for Web Forms

A `form_submitted` workflow runs for every web form. Use `field: "form.name"` to limit it to one. All fields of the new lead, and `answers.<field name>`, can be used too.

### Example Conditions

```json
[
  { "field": "status", "operator": "equals", "value": "open" },
  { "field": "value", "operator": "greater_than", "value": 100000 }
]
```

```json
[
  { "field": "previousStage", "operator": "equals", "value": "lead" },
  { "field": "stage", "operator": "equals", "value": "proposal" }
]
```

---

## Available Actions

Each action has a `type` and a `config` object whose properties depend on the type.

### `create_activity`

Creates an activity linked to the triggering entity.

| Config Field | Type | Required | Description |
|---|---|---|---|
| `type` | string | Yes | Activity type: `call`, `email`, `meeting`, `task`, `note` |
| `subject` | string | Yes | Subject line (supports template variables) |
| `description` | string | No | Description (supports template variables) |
| `ownerId` | string | No | Owner of the new activity; defaults to entity's ownerId |

### `send_email`

Sends an email through the SMTP server from **Settings**. It appears on the Email page and in the contact's history, like an email sent by hand, with the creator of the workflow as the sender.

| Config Field | Type | Required | Description |
|---|---|---|---|
| `to` | string | Yes | One address, or a template variable (see below) |
| `subject` | string | Yes | Email subject (supports template variables) |
| `body` | string | Yes | Plain text (supports template variables). HTML is shown as text |

| Recipient | `to` |
|---|---|
| The contact, the lead, or whoever submitted a form | `{{email}}` |
| The contact of a deal or activity | `{{contact.email}}` |
| Always the same person, such as a colleague | `sales@example.com` |

- **Unsubscribed addresses are skipped.** The only exception is a reply to a web form, sent to the address entered in it.
- A skipped email is not a failure. The execution log says why it was skipped.
- A failed email is not retried. The execution log says that it failed, and the Email page has the answer of the mail server.
- In emails, `{{value}}` of a deal is an amount such as `1.234,56 €`.
- **Emails to a contact or lead end with an unsubscribe link**, and carry the headers for the unsubscribe button of mail apps. It works [as in campaigns](./campaigns.md#unsubscribing): whoever uses it gets no more campaigns or automatic emails.
- Replies to web forms and emails to a fixed address have no unsubscribe link.
- The copy on the Email page leaves the link out, so that nobody unsubscribes the recipient by accident.

#### Replies to web forms

Anyone can enter someone else's address in a public form. Emails to an address from the form are therefore limited:

- Each address gets the same reply once per day (UTC).
- A company sends at most 100 replies per hour.
- Answers that contain a web address, such as `https://…` or `example.com`, are left out of the reply.

Avoid repeating long answers such as `{{notes}}` in a reply. Emails to a fixed address have no limits and contain everything that was entered.

### `update_field`

Sets a field on the triggering entity.

| Config Field | Type | Required | Description |
|---|---|---|---|
| `field` | string | Yes | Field name to update (see below) |
| `value` | unknown | No | New value (supports template variables if string) |

Only these fields can be updated; anything else is rejected when the workflow is saved and again when it runs. The list lives in `lib/workflows/updatableFields.ts`.

| Entity | Fields |
|---|---|
| Deal | `title`, `value`, `currency`, `stage`, `status`, `probability`, `expectedCloseDate`, `lostReason`, `notes`, `customFields.<name>` |
| Contact | `firstName`, `lastName`, `email`, `phone`, `company`, `jobTitle`, `country`, `city`, `address`, `currency`, `tags`, `notes`, `customFields.<name>` |
| Lead | `name`, `email`, `phone`, `company`, `source`, `status`, `tags`, `notes`, `customFields.<name>` |
| Activity | `type`, `subject`, `description`, `dueDate` |

### `assign_owner`

Reassigns the entity to a different user, who is [told by email](../auth.md). If it already belongs to them, nothing happens.

| Config Field | Type | Required | Description |
|---|---|---|---|
| `ownerId` | string | Yes | ID of the user to assign as owner. The editor shows a list of the team |

The user must belong to the company. When somebody is removed from the team, whoever takes over their records takes their place here too. If the user is not in the company for another reason, the owner stays the same and the execution log says why.

### `add_tag`

Appends a tag to the entity's `tags` array (contacts and leads only).

| Config Field | Type | Required | Description |
|---|---|---|---|
| `tag` | string | Yes | Tag to add (supports template variables) |

### `send_webhook`

POSTs the entity payload to an external URL with a 10-second timeout.

| Config Field | Type | Required | Description |
|---|---|---|---|
| `url` | string | Yes | Destination URL |

The payload sent is:

```json
{
  "trigger": "deal_created",
  "organizationId": "...",
  "entity": { ... },
  "sentAt": "2026-03-05T10:00:00.000Z"
}
```

---

## Template Variables

Template variables substitute entity field values into string configs. Use `{{fieldName}}` syntax, with dot notation for nested fields:

| Variable | Resolves to |
|---|---|
| `{{firstName}}` | Contact/entity's firstName |
| `{{lastName}}` | Contact/entity's lastName |
| `{{email}}` | Entity's email |
| `{{title}}` | Deal's title |
| `{{stage}}` | Deal's current stage |
| `{{value}}` | Deal's value in cents |
| `{{name}}` | Lead's name |
| `{{source}}` | Lead's source |
| `{{subject}}` | Activity's subject |
| `{{contact.firstName}}` | Only in `send_email`: the contact of a deal or activity. Also `lastName`, `email`, `phone`, `company`, `jobTitle`, `country`, `city` |
| `{{form.name}}` | Only for `form_submitted`: name of the web form. Also `form.id`, `form.slug` |
| `{{answers.budget}}` | Only for `form_submitted`: what was entered in the form field named `budget` |

Unmatched variables are replaced with an empty string.

---

## Enabling and Disabling

Toggle a workflow on or off without deleting it:

```
POST /api/workflows/:id/toggle
```

Returns the updated workflow with the new `active` value.

---

## Execution Log

Every workflow run creates a `WorkflowExecution` document.

| Field | Type | Description |
|---|---|---|
| `workflowId` | string | Which workflow ran |
| `trigger` | string | Which trigger fired |
| `entityType` | string | `deal`, `contact`, `lead`, or `activity` |
| `entityId` | string | ID of the triggering entity |
| `status` | `success` \| `partial_failure` \| `failure` | Overall outcome |
| `results` | Result[] | Per-action outcome |
| `executedAt` | string (ISO 8601) | When the workflow ran |

### Result Object

| Field | Description |
|---|---|
| `action` | Action type string |
| `success` | Whether this action succeeded |
| `error` | Error message if the action failed |
| `skipped` | Why there was nothing to do, for example because the recipient has unsubscribed |

### TTL

Execution logs are **automatically deleted after 90 days** via a MongoDB TTL index on `executedAt`.

### Viewing Logs

```
GET /api/workflows/:id/executions
```

Returns a paginated list of recent executions for a workflow.

---

## Validation Rules

### Create workflow

| Field | Rule |
|---|---|
| `name` | Required, max 100 chars |
| `description` | Optional, max 500 chars |
| `trigger` | Required, one of the trigger enum values |
| `conditions` | Array of condition objects (default empty) |
| `actions` | Array with at least one action |
| `active` | Boolean, default `true` |

---

## API Routes (Internal)

| Method | Path | Description |
|---|---|---|
| GET | `/api/workflows` | List workflows |
| POST | `/api/workflows` | Create a workflow |
| GET | `/api/workflows/:id` | Get a workflow |
| PUT | `/api/workflows/:id` | Update a workflow |
| DELETE | `/api/workflows/:id` | Delete a workflow |
| POST | `/api/workflows/:id/toggle` | Enable/disable |
| GET | `/api/workflows/:id/executions` | View execution log |

---

## Related

- [Deals](./deals.md) — deal triggers
- [Contacts](./contacts.md) — contact_created trigger
- [Leads](./leads.md) — lead triggers
- [Activities](./activities.md) — activity_completed trigger
- [Web Forms](./web-forms.md) — form_submitted trigger
- [Email](./email.md) — send_email action requires SMTP configuration
