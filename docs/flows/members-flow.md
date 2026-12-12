# Members Flow

[< Back to Overview](../UI-FLOW.md)

---

## Flow Diagram

```mermaid
flowchart TD
  MEMB["/settings/members -- Members"]
  MADD{{"Add Member Dialog"}}
  MDEL{{"Delete Member Dialog"}}

  MEMB -- "'+ Add Member'" --> MADD
  MADD -- "Submit" --> MEMB
  MADD -- "Cancel" --> MEMB

  MEMB -- "Change role (dropdown)" --> MEMB
  MEMB -- "'Remove member'" --> MDEL
  MDEL -- "Confirm" --> MEMB
```

---

## Screen: `/settings/members` -- Members

All workspace members can view this list. Owners and admins can add members, change roles and remove other members in the active workspace.

| Element                    | Type            | Action                                                                                         |
| -------------------------- | --------------- | ---------------------------------------------------------------------------------------------- |
| "+ Add Member" button      | Modal trigger   | Opens Add Member dialog (perm: `members.manage`)                                               |
| Member table: email + name | Display         |                                                                                                |
| Member table: role column  | Select or Badge | Choose admin, editor or viewer for an eligible member. Other roles appear as badges. |
| Member table: actions      | DropdownMenu    | Remove an eligible member after confirmation.                                            |
| Owner row                  | Display         | Owner badge with shield icon, no actions                                                       |
| Empty state                | Display         |                                                                                                |

> **Mobile**: renders `MemberMobileCards`.

---

## Dialogs

### Add Member Dialog

| Element      | Type   | Action                                     |
| ------------ | ------ | ------------------------------------------ |
| Email input  | Field  | Required, email validation                 |
| Role select  | Select | `admin` / `editor` / `viewer` (no `owner`) |
| "Cancel"     | Close  | Closes dialog                              |
| "Add Member" | Submit | POST → closes on success                   |

### Delete Member Dialog

| Element           | Type     | Action          |
| ----------------- | -------- | --------------- |
| Confirmation text | Display  | "Are you sure?" |
| "Cancel"          | Close    | Closes dialog   |
| "Confirm"         | API call | DELETE member   |

---

## Owner Protection

The console protects your own role and the owner’s role from edits and removal. Ownership transfer is available to the owner through the API at `POST /features/admin/members/:id/transfer-ownership`.
