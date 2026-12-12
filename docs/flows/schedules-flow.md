# Scheduled Changes Flow

[< Back to Overview](../UI-FLOW.md)

---

## Flow Diagram

```mermaid
flowchart TD
  FDET["/features/:key -- Feature Detail"]
  SCHED{{"Schedule Dialog (Modal)"}}
  CANCEL{{"Cancel Schedule Dialog"}}

  FDET -- "'Schedule Change' button" --> SCHED
  SCHED -- "Save" --> FDET
  SCHED -- "Cancel / close" --> FDET

  FDET -- "X button on pending schedule" --> CANCEL
  CANCEL -- "Confirm" --> FDET
  CANCEL -- "Cancel" --> FDET
```

---

## Schedule a change

Open [feature detail](features-flow.md) at `/features/:key` and choose **Schedule change**. Creating a change or cancelling a pending one requires `features.write`. To change the percentage of users reached by a rule, edit the [rule rollout](rollout-flow.md) manually.

### Change Type-Specific Fields

| Change Type | Field | Type | Details |
|---|---|---|---|
| `toggle` | Toggle value | Select | "Enable" (`true`) or "Disable" (`false`). Default: opposite of current `feature.enabled` |
| `default_value` | New default value | Typed input | Boolean selector, numeric field, plain text, or JSON editor based on the feature type |
| `environment` | Environments | Checkboxes | Starts with the current scope. Select one or more environments or choose **All environments** to remove restrictions. |

### Validation

- Enter a future date and time in the device's local time zone. The console sends the corresponding UTC timestamp.
- The console preserves strings, including numeric-looking strings, and sends booleans, finite numbers and non-null JSON values in their original types.
- The environment list comes from `GET /features/admin/environments`. Clearing the last selection requires a new choice. Only **All environments** sends an empty array.
- Validation errors keep the dialog open. While the request is pending, the dialog blocks duplicate submissions and dismissal. A successful creation refreshes the schedule list for that feature.

### API Payload

Submit one change per request to `POST /features/admin/features/:featureKey/schedules`.

```json
{
  "changeType": "environment",
  "payload": { "environments": ["dev", "uat"] },
  "scheduledAt": "2030-03-10T14:00:00Z"
}
```

| Change type | Example payload |
|---|---|
| `toggle` | `{"enabled":false}` |
| `default_value` | `{"defaultValue":0}` for a numeric feature |
| `environment` | `{"environments":[]}` for all environments |

The API also accepts `update` for a combination of `name`, `description`, `enabled`, `defaultValue` and `environments`. The dialog offers the three single-change options above.

---

## Track or cancel a change

The **Scheduled changes** section shows pending, executing and failed changes. Each card shows the change type, status, scheduled time and author. A pending change also shows a countdown. If a transaction rolls back, that change stays pending for the next poll. Later changes to the same feature wait their turn while unrelated features can continue.

To cancel a pending change, choose **X** and confirm. The console refreshes the schedule list after either outcome. A change that already started cannot be cancelled.

The server checks for due changes on startup and every 30 seconds. The page checks the status when the scheduled time arrives and refreshes feature data when it detects completion. Failed changes stay visible with the time of the attempt when available. For completed and cancelled changes, check `GET /features/admin/features/:featureKey/schedules`.
