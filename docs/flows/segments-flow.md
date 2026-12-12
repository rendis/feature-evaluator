# Segments Flow

[< Back to Overview](../UI-FLOW.md)

## List and details

Open `/segments` to search by name or key and page through segments. Select a name in the table or a card on mobile to open `/segments/:key`. Reading segments requires `segments.read`. Creating, editing, importing and deleting require `segments.write`.

- **Create segment** opens a dialog. Enter a name and optionally a description. Review the generated snake_case key before saving. The key must start with a letter and contain 2–128 lowercase letters, digits or underscores. Saving posts to `/features/admin/segments` and opens the new segment.
- **Edit segment** opens the same dialog with the saved settings. The key stays fixed. Saving sends a PUT to `/features/admin/segments/{key}` and preserves imported data. Cancel discards unsaved changes.
- **Cache** settings control membership checks and record lookups independently. Each enabled cache accepts a TTL of 30–3600 seconds and defaults to 300 seconds.
- **Delete segment** requires confirmation, deletes the segment and its records, and returns to the list.

The detail page shows the segment name, key and record count. **Schema** shows the key path, source, inferred fields and JSON schema. **Data** lists records in pages of 20. Search by record key, select a row or activate its key with the keyboard to inspect the JSON attributes. If loading records fails, use Retry.

## Importing records

**Import data** replaces the entire dataset and schema. Include all records you want to keep in one import. The console keeps the revision from when you opened the editor. If someone else changes the segment before you confirm, your import stays on the review step. Keep a copy of your input and reopen the segment to inspect the new data before replacing it.

1. **Upload data.** Choose a CSV or JSON file or paste its contents. CSV supports automatic delimiter detection, comma, semicolon, tab and pipe. Give each column a unique header. Avoid combining object fields and array entries under the same path, such as `items.name` and `items[0]`. Dotted headers such as `user.id` create nested fields. JSON must be an array of objects. Use strings for identifiers with leading zeros or more digits than JavaScript can represent safely. Large inputs are analyzed in a background worker. Cancel this step to edit the input without starting an import.
2. **Choose key.** Review the suggested field and the five-row preview. Quote long numeric identifiers in JSON. The key path must resolve to a non-empty string or a number strictly between −2^53 and 2^53 in every record and be unique across the dataset. Fields with repeated values are excluded. Select a duplicate field to see the affected rows or download a CSV report.
3. **Review schema.** Inspect the inferred types and raw schema. Go back to correct the source or key if needed.
4. **Confirm.** Check the target segment, record count, key path and source. Start the import only when you intend to replace the dataset. The server accepts up to 1 MiB for the complete JSON request, including records and schema. A CSV can expand beyond that limit when converted.
5. **Results.** Check the inserted count and dataset version. Close the wizard to return to the detail page. After a successful replacement the records filter clears and pagination returns to page one.

For example, both rows in this CSV have distinct keys when you select `user.id`.

```csv
user.id,plan
0001,basic
1,pro
```

The console sends one POST to `/features/admin/segments/{key}/data/import` with `mode` set to `replace`. PostgreSQL inserts the new version, updates the schema and active version, and removes old records in a single transaction. Validation failures leave the previous dataset in place. If the connection drops, check the current dataset before retrying.
