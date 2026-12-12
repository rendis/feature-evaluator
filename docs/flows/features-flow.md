# Features Flow

[< Back to Overview](../UI-FLOW.md)

---

## Flow Diagram

```mermaid
flowchart TD
  FLIST["/features -- Feature List"]
  FNEW["/features/new -- Create"]
  FDET["/features/:key -- Detail"]
  FEDIT["/features/:key/edit -- Edit"]
  RNEW["/features/:key/rules/new -- New Rule"]
  REDIT["/features/:key/rules/:ruleId/edit -- Edit Rule"]
  FDEL{{"Delete Feature Dialog"}}
  RDEL{{"Delete Rule Dialog"}}
  OBS["/features/:key/observability"]

  FLIST -- "Create feature" --> FNEW
  FLIST -- "Select feature" --> FDET
  FNEW -- "Save" --> FDET
  FDET -- "Edit" --> FEDIT
  FEDIT -- "Save" --> FDET
  FDET -- "Delete" --> FDEL
  FDEL -- "Confirm" --> FLIST
  FDET -- "Create or clone rule" --> RNEW
  RNEW -- "Save" --> FDET
  FDET -- "Edit rule" --> REDIT
  REDIT -- "Save" --> FDET
  FDET -- "Delete rule" --> RDEL
  RDEL -- "Confirm" --> FDET
  FDET -- "Observability" --> OBS
```

## Find a feature

Open `/features` to search by name or key and filter by status, environment or tags. An environment filter also shows features that apply in all environments. Select a feature to open its detail page. Select **Create feature** to start a new draft. Viewing features requires `features.read`. Editing, toggling, scheduling and testing rule expressions require `features.write`.

## Create and edit

The builder at `/features/new` and `/features/:key/edit` has four steps.

1. **Feature.** Enter a name and optional description. Check the generated snake_case key. It must start with a letter and contain 2–128 lowercase letters, digits or underscores. Choose public, optional or required authentication. Required authentication needs an active auth profile. Manage profiles under `/settings/auth-profiles`.
2. **Value.** Select boolean, string, number or JSON and enter a default of that type. The key and value type stay fixed after creation.
3. **Inputs.** Define the headers that rules can use, including their types and whether they are required. Add a sample request body as a JSON object to make its fields available in the editor.
4. **Configuration.** Add tags, choose environments, set optional start and end times, and configure caching or a trial. If both times are set, the start must precede the end.

Review the preview and save to open `/features/:key`. A new feature starts disabled. Enable it from the list or detail page when ready. If someone changed the feature or rule while you were editing, copy your draft and reopen the editor before applying your changes.

### Scope, cache and trials

- Leaving all environments unselected allows every environment, including requests without an environment header. Explicitly selecting `dev`, `uat` and `production` restricts the feature to those three values.
- **Evaluation cache** stores the feature configuration used for evaluation in Redis. Set a TTL of 30–3600 seconds. The evaluator still makes a decision for each request. [Segment lookups](segments-flow.md), external API calls and [experiment lookups](experiments-flow.md) have separate cache settings.
- A trial end date requires a trial value of the feature's type. A value without a feature deadline can be used by a [pack trial](packs-flow.md). An active trial with a value takes precedence over experiments and rules.

## Manage rules

The detail page shows the feature's status, scope, linked packs, [scheduled changes](schedules-flow.md), rules and [recent changes](history-flow.md).

**Deleting a feature is permanent.** Confirming removes its rules, schedules, experiments and their exposure and conversion records. It also unlinks the feature from every pack. To suspend the feature temporarily, disable it instead.

Choose **Create rule** or **Clone** to open `/features/:key/rules/new`. A clone starts as a separate draft with a new priority. Choose **Edit** to open `/features/:key/rules/:ruleId/edit`.

1. **Rule.** Set the name, priority, enabled state and return value. Use an integer from 0 to 10,000. Smaller numbers run first. The value must match the feature type.
2. **Expression.** Combine conditions in groups and review the generated expression. Compare request or derived fields with fixed values, look up segment records by an input field, or map inputs and fixed values to a configured external API. Each API condition can cache its result in Redis. **Advanced** allows manual expression editing. If you remove an API call or segment lookup, remove its connection as well. Returning to visual mode asks before discarding manual changes.
3. **Rollout.** Optionally [limit the percentage](rollout-flow.md) of matching users.

Save to return to detail. Drag rules or use the up and down buttons to change their order. If another editor changed the feature, the console refreshes the list. Review that order before trying again. During rule evaluation the first enabled rule that matches and passes its rollout supplies the value. If no rule qualifies, the default applies.

### Simulate evaluation

In **Expression**, enter sample headers and a JSON request body. When the feature has an auth profile, the authentication switch simulates the profile outcome. Use sample data since testing can resolve real segment records and call configured external APIs.

For example, to test a tenant assignment, enter this request body.

```json
{ "context": { "tenant": { "id": "tenant_123" } } }
```

Select **Test rule**. Inspect the match, expression value, derived fields, queried segments and any error. For packs, check `derived.packGranted` and the flag for each pack in `derived.packs`. Changing inputs or the expression clears the previous result.

A match confirms the draft expression for that scenario. The simulator skips rule ordering, percentage rollout and the full feature decision. To check the final value, evaluate the saved feature with the intended credentials, environment and context.

## Observability

Open **Observability** at `/features/:key/observability` with `audit.read`. Check evaluation volume, duration and Redis usage. Compare rule matches, timing and cache behavior. Select a rule to inspect its external calls and recent traces. Press Escape to close the detail panel. If the aggregates are unavailable you can still inspect stored traces and retry the metrics query.

Search traces by request ID or filter by rule, cache status and Redis use. If there are no traces, clear the filters and check for recent evaluations. See the [audit log](audit-flow.md) for saved evaluation errors.
