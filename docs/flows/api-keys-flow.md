# API Keys Flow

[< Back to Overview](../UI-FLOW.md)

## Screen: `/settings/api-keys` -- API Keys

The page requires `members.manage` (owner or admin). Check the workspace in the header first. Each key belongs to one workspace.

```mermaid
flowchart TD
  LIST["/settings/api-keys"] -- "Create key" --> CREATE["Choose permissions and expiration"]
  CREATE -- "Save" --> SHOW["Copy the secret once"]
  LIST -- "Rotate and confirm" --> SHOW
  SHOW -- "Dismiss" --> LIST
  LIST -- "Revoke and confirm" --> REVOKED["Revoked"]
```

## Create a key

1. Enter a name and an optional description. The console creates an administrative API key.
2. Select at least one permission. For example, reading packs requires `packs.read` and reporting [experiment conversions](experiments-flow.md) requires `experiments.write`.
3. Optionally choose an expiration date. The key expires at the end of that day in your local time. The expiration must be in the future.
4. Choose **Create**. Copy the secret and store it securely before dismissing the dialog. You cannot retrieve it later.

For a key that authenticates requests to an individual feature, configure the feature's authentication profile under `/settings/auth-profiles`.

## Rotate or revoke

The table shows permissions, last use, expiration and status. Keys within 30 days of expiration are marked as expiring soon.

- **Rotate** replaces the secret immediately. Confirm, copy the new secret from the one-time dialog and update clients. Rotation keeps the existing permissions and expiration.
- **Revoke** disables the key. Confirm to leave it listed as revoked with no further actions.
- An expired key can still be revoked. To resume access, create a new key.
