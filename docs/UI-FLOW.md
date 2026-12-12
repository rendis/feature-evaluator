# UI Flow Diagram -- Feature Evaluator Console

Use the site map to find a page, then follow the module guides for actions, permissions and results.

The creation pages use `/new`. For a feature, auth profile or external API whose key is literally `new`, the console uses `/~new` for its detail page. The backend and MCP keep the key `new`.

---

## Site Map

```mermaid
graph TD
  ROOT["Console"]

  ROOT --> LOGIN["/login"]
  ROOT --> AUTH_CB["/auth/callback"]
  ROOT --> AUTH_AD["/auth/access-denied"]
  ROOT --> AUTHED["Signed-in workspace"]

  AUTHED --> DASH["/ -- Dashboard"]
  AUTHED --> FEAT["/features -- Features"]
  AUTHED --> SEG["/segments -- Segments"]
  AUTHED --> EXP["/experiments -- Experiments"]
  AUTHED --> PACKS["/settings/packs -- Packs"]
  AUTHED --> AUDIT["/audit -- Audit Log"]
  AUTHED --> HIST["/history -- Change History"]
  AUTHED --> POLICY["/settings/security -- Security"]
  AUTHED --> EXTERNAL["/settings/external-apis -- External APIs"]
  AUTHED --> PROFILES["/settings/auth-profiles -- Auth Profiles"]
  AUTHED --> MEMBERS["/settings/members -- Members"]
  AUTHED --> APIKEYS["/settings/api-keys -- API Keys"]
  AUTHED --> WS["/settings/workspaces -- Workspaces"]

  FEAT --> FEAT_SUB["Feature editor + Rules + Simulation + Observability"]
  SEG --> SEG_SUB["Segments + Import + Records"]
  PACKS --> PACKS_SUB["Pack editor + Inheritance + Activations"]
  EXP --> EXP_SUB["Draft + Variants + Metrics + Results"]
  HIST --> HIST_SUB["Timeline + Filters + Diff Viewer"]
  WS --> WS_SUB["Create + Archive + Restore + Header selector"]

  click DASH "flows/dashboard-flow.md"
  click FEAT "flows/features-flow.md"
  click SEG "flows/segments-flow.md"
  click PACKS "flows/packs-flow.md"
  click AUDIT "flows/audit-flow.md"
  click MEMBERS "flows/members-flow.md"
  click APIKEYS "flows/api-keys-flow.md"
  click LOGIN "flows/auth-flow.md"
  click EXP "flows/experiments-flow.md"
  click HIST "flows/history-flow.md"
  click WS "flows/workspaces-flow.md"
```

---

## Module Flows

| Module | Entry point | Common tasks |
| --- | --- | --- |
| [Auth](flows/auth-flow.md) | `/login` | Sign in, return to the requested page, handle denied access |
| [Dashboard](flows/dashboard-flow.md) | `/` | Check services, workspace metrics and recent activity |
| [Features](flows/features-flow.md) | `/features` | Configure inputs, values and caching, simulate rules and inspect traces |
| [Rollouts](flows/rollout-flow.md) | Rule editor | Limit a rule to a percentage of matching users |
| [Schedules](flows/schedules-flow.md) | Feature detail | Schedule a future change or cancel a pending one |
| [Segments](flows/segments-flow.md) | `/segments` | Import records, inspect a schema and configure lookup caches |
| [Packs](flows/packs-flow.md) | `/settings/packs` | Group features, inherit plans and manage assignments |
| [Experiments](flows/experiments-flow.md) | `/experiments` | Configure variants, compare results and choose a winner after completion |
| [Audit](flows/audit-flow.md) | `/audit` | Filter evaluation errors |
| [Change History](flows/history-flow.md) | `/history` | Find edits and compare changed fields |
| [Members](flows/members-flow.md) | `/settings/members` | Add members, change roles and remove access |
| [API Keys](flows/api-keys-flow.md) | `/settings/api-keys` | Create, rotate and revoke administrative keys |
| [Workspaces](flows/workspaces-flow.md) | `/settings/workspaces` | Create, archive and restore workspaces |

## Navigation and settings

The header contains the workspace selector, language and theme controls and the account menu. Switching workspaces opens the dashboard. Below 1024px, use the header menu to open the sidebar. On desktop the sidebar can collapse.

Packs appear in the main navigation alongside Features and Segments. The settings section also includes the following pages.

- Use **Auth profiles** at `/settings/auth-profiles` to define how features authenticate requests. Create a profile at `/settings/auth-profiles/new` or edit one at `/settings/auth-profiles/:key`.
- Open **External APIs** at `/settings/external-apis` to see which integrations rules can use. Configure an integration at `/settings/external-apis/new` or edit one at `/settings/external-apis/:key`.
- **Security** at `/settings/security` controls global CORS origins. An owner can edit app-managed entries, review inherited entries and check the effective list. Inherited entries come from deployment settings.

## Unsaved changes

The feature, rule, experiment, external API and auth profile editors track unsaved changes. When prompted, choose **Stay** to keep editing or **Leave** to discard the draft. Closing or refreshing the tab can also trigger a browser warning.

## Permissions

Roles apply in the selected workspace. Each row includes the capabilities of the rows above it.

| Role | Capabilities |
| --- | --- |
| Viewer | Read features, segments, packs, experiments and members. Inspect the dashboard, audit log, history and feature observability. |
| Editor | Manage features, rules and schedules (`features.write`), segments (`segments.write`), packs and assignments (`packs.write`) and experiments (`experiments.write`). |
| Admin | Manage members and administrative keys (`members.manage`), auth profiles and external APIs (`settings.manage`). |
| Owner | Manage security policy (`security.manage`), create workspaces and archive or restore owned workspaces. |

See [Workspaces](flows/workspaces-flow.md) for first-time setup and recovery when there is no active workspace.
