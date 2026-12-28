# End-to-end tests

These tests run the production build against a real MongoDB, a fake mail server
and a real browser. GitHub runs them on every pull request
([ci.yml](../../.github/workflows/ci.yml)).

## Running them

```bash
docker compose -f docker-compose.dev.yml up -d mongo
pnpm exec playwright install chromium   # once
pnpm build
pnpm test:e2e
pnpm test:e2e gdpr                      # only files with "gdpr" in their name
```

The tests use the last build, so run `pnpm build` again after changing the app.

| Variable | Purpose |
|---|---|
| `TEST_MONGODB_URI` | The MongoDB server to use. Default: the one from `docker-compose.dev.yml`. |
| `PLAYWRIGHT_CHANNEL` | `chrome` uses your installed Chrome, so you can skip the Chromium download. |

Each test file creates a database named `e2e_…` and drops it at the end. Your
development data is not touched. If you interrupt a run, its databases stay
behind and can be deleted.

App logs and screenshots are in `test-results/`. On GitHub, a failed run has them
attached as an artifact.

## What is covered

| File | What it checks |
|---|---|
| `campaign-delivery` | Everyone gets each email once; pausing, retries and mail server errors |
| `campaign-recovery` | Crashes while sending, two app servers at once, MongoDB starting late |
| `campaign-schedule` | Starting on time, cancelling, downtime, two app servers at once |
| `assignment-emails` | Who is told about a new record by email, and who is not |
| `automations` | Emails sent by automations and their unsubscribe link, automatic replies to web forms and their limits |
| `email-tracking` | Opens and clicks, and that made-up links do not redirect |
| `unsubscribe` | Links, one-click headers, resubscribing |
| `webhooks` | Events for changes in the app, by web forms and by automations; signatures, retries and switching off |
| `gdpr` | The export is complete, and nothing personal is left after an erasure |
| `records` | Updates, custom fields, workflows, web forms, access without a login |
| `roles` | What sales reps, managers and admins can see and change, and the reports of a sales rep |
| `team` | Invitations, joining with a new or an existing account, changing roles, removing people |
| `forgot-password` | Links for a new password: who gets one, how long and how often it works |
| `wrong-passwords` | The limits on guessing passwords, and that they do not lock out the owner |
| `registration` | Closing registration: who can still get in, and who cannot |
| `sessions` | A password change signs out every other session |
| `pages` | Every page opens without errors; the pipeline board, forms and previews |

Separation between companies is checked by [scripts/verify](../../scripts/verify/README.md).

## Adding tests

- **A new feature that stores personal data:** also store some in the setup of
  `gdpr.test.mjs`. The tests then fail until the export and the erasure cover it.
- **A new API route:** decide what sales reps may do with it and add it to
  `roles.test.mjs`.
- **A new page:** add it to the list in `pages.test.mjs`.
- Give each test its own company with `createCompany()`, so tests don't affect
  each other.
- Wait for a result with `waitUntil()`, not for a fixed time. The exception is
  checking that something does *not* happen.
- `startMailServer()` can refuse, delay or drop emails. The options are described
  in `support/smtp.mjs`.
