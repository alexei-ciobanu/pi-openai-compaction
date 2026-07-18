# Upstream documentation snapshots

These files preserve the primary documentation used to choose this extension's provider-specific replay policies.
They are fetched from the providers' official Markdown endpoints without hand editing.

- `xai-context-compaction.md` — xAI context compaction guide
- `openai-compaction.md` — OpenAI Responses compaction guide
- `manifest.json` — source URLs, retrieval time, and SHA-256 hashes

Check for silent upstream changes without modifying the baseline:

```bash
bun run upstream:check
```

After reviewing a reported diff and updating the implementation or provider contract documentation as needed:

```bash
bun run upstream:update
```

Never update snapshots automatically in ordinary CI. The scheduled drift workflow only reports differences.
