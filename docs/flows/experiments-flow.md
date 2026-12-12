# A/B Testing / Experiments Flow

[< Back to Overview](../UI-FLOW.md)

## Flow Diagram

```mermaid
flowchart TD
  LIST["/experiments"] --> NEW["/experiments/new"]
  NEW -- "Create draft" --> LIST
  LIST -- "Select experiment" --> DETAIL["/experiments/:id"]
  DETAIL -- "Draft" --> DRAFT["Draft"]
  DETAIL -- "Running, paused or completed" --> RESULTS["Results"]
  RESULTS -- "After completion" --> DONE
  DRAFT -- "Save" --> LIST
  DRAFT -- "Start" --> RUNNING["Running"]
  RUNNING -- "Pause" --> PAUSED["Paused"]
  PAUSED -- "Resume" --> RUNNING
  RUNNING -- "Complete" --> DONE["Completed"]
  PAUSED -- "Complete" --> DONE
  DONE -- "Declare winner and confirm" --> WINNER["Apply winning value to feature default"]
```

## Create and edit a draft

Open `/experiments` to see each experiment's feature key, status, variant count and winner, if any. All workspace roles can read experiments and results. Creating, editing and changing the experiment state require `experiments.write`.

1. Choose **Create experiment**. If the workspace has no features, [create a feature](features-flow.md) first.
2. Select the feature, enter a name and optionally add a description. The feature stays fixed after creation.
3. Configure at least two variants. Give each a unique key, a value matching the feature type and a whole-number weight from 0 to 100. The weights must total 100%. You can add more than four variants. For example, five variants at 20% each split traffic evenly by weight. A variant with weight 0 receives no traffic.
4. Optionally add metrics with unique keys and display names. Put the conversion metric you want to compare first.
5. If you enable **Lookup cache**, choose a TTL of 30–3600 seconds. This caches the lookup of the running experiment for the feature. Each user still gets an individual assignment.
6. Save to return to the list. Open the draft to review it. Save pending edits before starting. A conflict keeps your edits on screen. Copy them and reopen the current draft before merging changes.

## Run the experiment

Only one experiment can run per feature at a time. Confirm **Start** to replace the draft form with results. When an evaluation reaches the running experiment with a user ID, that ID determines the variant consistently. Evaluations without a user ID skip assignment.

**Pause** suspends assignment. **Resume** restarts it. You can **Complete** a running or paused experiment. Completion is permanent and leaves the current feature default in place until you choose a winner.

## Read results and declare a winner

The results refresh every 30 seconds. If loading fails, choose **Retry**. With no recorded exposures the page shows an empty message. Without metrics the table shows exposures only.

With metrics, the chart and table compare the **first metric**. For each variant, the conversion rate divides the number of distinct users who converted by the number of exposed users. The table includes 95% confidence intervals and shows a significance indicator when applicable.

Your application sends conversions to `POST /features/eval/conversions` with an authenticated identity permitted to write experiments in the same workspace. A conversion must reference a configured metric and a user already exposed to that experiment. Running and completed experiments accept conversions, so late conversions can change the results after completion.

**Declare winner** appears only after completion, once results are available, if you have write permission and no winner has been chosen. Select a variant and confirm to set its value as the feature's default. The winner badge replaces the buttons. You cannot choose another winner.
