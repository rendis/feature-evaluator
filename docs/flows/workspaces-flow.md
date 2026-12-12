# Workspaces Flow

[< Back to Overview](../UI-FLOW.md)

## Choose a workspace

After [sign-in](auth-flow.md), the console reuses the last selected workspace if it is still active and accessible. Otherwise it prefers an active workspace where you already have a role.

- **First setup.** When no workspace exists and setup is allowed, create the first workspace. The creator becomes its owner.
- **No active workspace.** If you have access to archived workspaces, onboarding lists them. Owners can restore their workspaces. A workspace available for initial ownership can also be restored and claimed.
- **No access.** If neither option is available, the console shows the access denied page.

## Switch from the header

Open the workspace selector and choose another active workspace. The selector is disabled while a save is pending. If an editor has unsaved changes, choose **Stay** to keep editing or **Leave** to discard the draft.

Switching opens the [dashboard](dashboard-flow.md) with the new workspace's role and data. The console remembers the key locally, clears cached data for the previous workspace and sends the selected key in the `X-Workspace` request header.

## Manage workspaces at `/settings/workspaces`

The page separates active and archived workspaces. The **Current** badge marks the selected workspace. Your permissions can differ between workspaces.

### Create

An owner of the current workspace can open the creation dialog. Enter a name (up to 256 characters) and optionally a description (up to 1024 characters). Review the generated snake_case key. It must start with a letter and contain 2–128 lowercase letters, digits or underscores. Editing the key stops automatic updates from the name.

Save to create the workspace with yourself as owner. Use the header selector to switch to it and [add members](members-flow.md).

### Edit

Choose **Edit** on an active workspace you own. You can change its name and description. The workspace key stays the same. If someone else saves first, copy your draft and reopen the editor to review the latest version.

### Archive and restore

You can archive a workspace that contains data. First review its [scheduled changes](schedules-flow.md). Pending changes can still run while the workspace is archived, so cancel any you want to prevent.

Choose **Archive** on a workspace you own and check its name before confirming. Archiving retains its data and memberships, removes it from the selector and blocks evaluations with HTTP 403. If you archive the current workspace, the console selects another active one when available.

Use **Restore** in the archived section to make an eligible workspace active again. On success, the console switches to the restored workspace.
