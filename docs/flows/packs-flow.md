# Feature Packs Flow

[< Back to Overview](../UI-FLOW.md)

---

## Flow Diagram

```mermaid
flowchart TD
  PLIST["/settings/packs -- Pack List"]
  PFORM{{"Create Pack Dialog (Modal)"}}
  PDET["/settings/packs/:key -- Detail"]
  PEDIT{{"Edit Pack Dialog (Modal)"}}
  PDEL{{"Delete Pack Dialog"}}
  ACTD{{"Activate Dialog"}}
  DEACTD{{"Deactivate Dialog"}}
  ADDF{{"Add Features Dialog"}}
  REMF{{"Remove Feature Dialog"}}

  PLIST -- "'+ New Pack'" --> PFORM
  PFORM -- "Save" --> PDET
  PFORM -- "Cancel / close" --> PLIST
  PLIST -- "Click pack name" --> PDET
  PLIST -- "Toggle switch" --> PLIST
  PLIST -- "Delete" --> PDEL

  PDET -- "Back arrow" --> PLIST
  PDET -- "'Edit'" --> PEDIT
  PEDIT -- "Save" --> PDET
  PEDIT -- "Cancel / close" --> PDET
  PDET -- "Delete icon" --> PDEL
  PDEL -- "Confirm" --> PLIST
  PDET -- "Toggle switch" --> PDET

  PDET -- "'Add Features'" --> ADDF
  ADDF -- "Confirm" --> PDET
  PDET -- "X on feature card" --> REMF
  REMF -- "Confirm" --> PDET

  PDET -- "'Activate'" --> ACTD
  ACTD -- "Confirm" --> PDET
  PDET -- "Deactivate action" --> DEACTD
  DEACTD -- "Confirm" --> PDET
```

---

## List and create plans

Open **Packs** at `/settings/packs`. Search by name or key and page through 20 results at a time. The feature count includes distinct direct and inherited features. Viewing packs requires `packs.read`. Changing a pack, its features or its assignments requires `packs.write`.

Choose **New Pack** and enter a name. Review the suggested snake_case key before saving. It must start with a letter and contain 2–128 lowercase letters, digits or underscores. The key stays fixed after creation.

Select up to 50 direct features. Optionally add a description, plan tier, parent packs and a trial end date. A pack cannot inherit from itself, even indirectly. New packs start disabled unless you turn on **Enable pack**. Save to open `/settings/packs/:key`.

See [Plan entitlements](../plan-entitlements.md) for how assignments affect evaluations.

## Review features and inheritance

The **Features** tab separates direct features from those inherited through enabled parents.

- Use **Add Features** to search and select features, then confirm the selection. Removing a direct feature requires confirmation. It can still appear under **Inherited** if a parent supplies it.
- To change an inherited feature, edit the parent or change **Inherits from** on this pack. Use **Edit** on the detail page to update pack settings.
- If the pack changed while the editor was open, copy pending edits and reopen it to review the current version before saving.

## Activate a pack

1. Open **Activations** and choose **Activate**.
2. Select tenant, campus or program. Enter the exact target ID used in evaluation requests. The console trims spaces at either end by default. If they are part of the ID, check **Keep leading and trailing spaces in the ID**. The API always preserves them.
3. Leave expiration off for an open-ended assignment or select a future date and time in your local time zone.
4. Confirm. The same pack and target cannot have two current assignments. Activating again after expiry replaces the expired assignment.

A disabled pack keeps its assignments. An enabled pack with a matching, unexpired assignment sets `derived.packGranted` to true. Check individual pack flags in `derived.packs` in [rules and their simulator](features-flow.md). Configure the rule's return value to implement the plan. Assigning a pack alone leaves the feature default unchanged.

For a trial, set the pack's **Trial until** and configure a trial value on the feature. The trial ends at its deadline or when the assignment expires, whichever comes first. An active feature-level trial takes precedence.

## Remove access

Search by target ID on the **Activations** tab. The list shows 20 assignments per page, newest first, including expired assignments. Check the target type as well as its ID.

- **Deactivate** removes the selected assignment after confirmation. If someone replaced it while the dialog was open, the new assignment remains in place. Review the refreshed list before trying again.
- **Disable** suspends the whole pack while preserving its assignments. Re-enabling restores the effect of assignments that are still valid.
- **Delete** removes the pack and its assignments after confirmation.

To [trace an assignment in history](history-flow.md#trace-a-pack-assignment), use **ID** on its row before deactivating it. If the clipboard is unavailable, copy the ID from the field that appears. History records the assignment ID on creation and removal and omits the target ID and metadata. A scheduled expiry takes effect during evaluation and does not generate a removal event.

Other packs and rules can still grant the same feature. Use the rule simulator to inspect conditions, then [evaluate the feature](../plan-entitlements.md#requests) to confirm the effective value.
