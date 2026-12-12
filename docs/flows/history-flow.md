# Change history

[Back to the console guide](../UI-FLOW.md)

Open `/history` to see recorded changes in the selected workspace, newest first. All roles with `audit.read` can view the timeline. For evaluation errors, open the [audit log](audit-flow.md).

## Find a change

1. Choose an entity type (feature, rule, segment, pack or experiment) and an action (create, update, delete, toggle or reorder). **All entities** and **All actions** include every option.
2. To filter by actor, enter the exact value shown on the event. Use `system:scheduler` for executed [scheduled changes](schedules-flow.md).
3. Select a date range. The console includes both days in your local time zone and sends their boundaries as UTC timestamps. If you call the [API](../api-reference.md#changelog) directly, dates without times refer to UTC days.
4. Wait for the list to refresh. Previous results remain visible during loading. Changing any filter returns you to the first page. Use the page controls for older events.

The timeline shows up to 20 entries per page. If a request fails, choose **Retry**. If the results are empty, check the workspace and clear the filters.

## Compare values

An event shows the action, entity key, actor and time. A rule can also show the parent feature key. Open an event with a change count to compare the previous and new values of each field. Events without field changes have no comparison to open.

The [feature detail page](features-flow.md) shows up to ten recent changes for that feature when entries are available. **View all history** opens the full workspace timeline.

## Trace a pack assignment

Before deactivating an assignment, open [Packs → Activations](packs-flow.md#remove-access) and choose **ID** on its row. You can also read the assignment ID from the activation response.

Filter history by **Pack** and **Update**. Open **Assignment created** and **Assignment removed** for the pack and compare the **Assignment ID** in both events. Automatic expiry takes effect during evaluation and produces no removal event.
