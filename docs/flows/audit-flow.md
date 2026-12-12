# Audit Flow

[< Back to Overview](../UI-FLOW.md)

---

## Flow Diagram

```mermaid
flowchart LR
  DASH["/ (Dashboard)"] -- "View audit log" --> AUDIT["/audit"]
  AUDIT -- "Apply filters" --> AUDIT
  AUDIT -- "Paginate" --> AUDIT
```

---

## Screen: `/audit` -- Audit Log

Open the log from the sidebar or the [dashboard](dashboard-flow.md) to inspect evaluation errors in the active workspace. Access requires `audit.read`. Changing any filter returns to page one.

| Element           | Type    | Action                                                                         |
| ----------------- | ------- | ------------------------------------------------------------------------------ |
| Feature key input | Filter  | Filter by feature key                                                          |
| Tenant ID input   | Filter  | Filter by tenant ID                                                            |
| Error type input  | Filter  | Filter by error type                                                           |
| From date picker  | Filter  | Start date                                                                     |
| To date picker    | Filter  | End date                                                                       |
| Audit table rows  | Display | Columns: date, feature key, error type (badge), message, tenant ID, request ID |
| Pagination        | State   | Previous / Next                                                                |
| Empty state       | Display | Check your filters if no errors match.                                         |

On mobile, cards show the error type, date, feature key and message, plus tenant and rule IDs when available. Use the desktop table for the request ID. For configuration changes, open [Change History](history-flow.md).
