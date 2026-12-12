# Percentage Rollouts Flow

[< Back to Overview](../UI-FLOW.md)

## Limit a rule

Open [feature detail](features-flow.md) at `/features/:key` and create or edit a rule. Changing a rollout requires `features.write`.

1. Select **Rollout** in the rule builder.
2. Turn on the rollout switch. For a new rule the percentage starts at 100. Use the slider or number input to choose a whole number from 0 to 100.
3. Save and check the rule list. A badge appears for limits below 100%, including 0%. Turn the switch off and save to remove the limit.

## How the percentage applies

The server checks the rollout after the expression matches. At 0% the rule never supplies a value. At 100% or with no limit, every matching request qualifies. When the rollout excludes a request, evaluation continues to the next rule.

For identified users, the feature and user ID determine a stable group. Increasing the limit includes the earlier group as long as the feature's rollout salt stays the same.

**Requests without a user ID pass any positive percentage.** Supply a stable `context.user.id` to limit exposure. To verify the rollout, evaluate the saved feature with several user IDs. The expression simulator alone checks only the condition.

To expand a rollout from 10% to 50% and then 100%, edit and save the same rule at each step. [Scheduled changes](schedules-flow.md) apply to feature settings only. The scheduler cannot change a rule's percentage.
