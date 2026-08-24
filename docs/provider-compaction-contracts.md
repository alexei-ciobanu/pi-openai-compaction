# Provider compaction contracts

This is the authoritative map from upstream provider behavior to the replay policies implemented by this extension.
Review it whenever an upstream evidence snapshot changes.

## Policy matrix

| Provider | Policy | Replay layout |
|---|---|---|
| OpenAI API (`openai`) | `canonical-window` | complete compact endpoint output, unchanged and in order; live post-compaction tail |
| OpenAI Codex subscription (`openai-codex`) | `codex-fresh-context` | retained user messages plus the Responses compaction v2 item; fresh current Pi/Codex prompt context; live tail; provider-authored trailing prompt items |
| xAI (`xai`) | `xai-compaction-head` | complete singleton compact output as the new head; live post-compaction tail |

Custom native-compaction transports must advertise one of these policies per model. The E2EE relay derives it from
the authenticated upstream provider.

## OpenAI API: `canonical-window`

The official OpenAI guide says standalone compaction output generally contains more than the compaction item, calls
the returned window canonical, and says to pass it into the next Responses request **as-is**. The extension therefore:

1. persists every structured item returned in `output`;
2. does not prune or reorder that stored window during replay or repeated compaction;
3. removes the fresh prompt envelope that Pi normally adds ahead of conversation input; and
4. appends only input after the Pi compaction boundary.

Primary evidence:

- [Live OpenAI compaction guide](https://developers.openai.com/api/docs/guides/compaction)
- [Captured Markdown](upstream/openai-compaction.md)
- OpenAI Python's generated [`CompactedResponse.output`](https://github.com/openai/openai-python/blob/d4dceb221b9a92c55c232d5b330ae89beb539415/src/openai/types/responses/compacted_response.py#L23-L27) describes retained user messages followed by one compaction item.

This policy deliberately does not assume that the opaque compaction item is the first item in the returned window.

## OpenAI Codex: `codex-fresh-context`

Codex now performs remote compaction through a streamed normal Responses request. The client appends a
`{"type":"compaction_trigger"}` input item and sends the `remote_compaction_v2` beta feature, then extracts exactly one
opaque `compaction` item from the SSE response. It retains up to approximately 64,000 tokens of recent real user
messages—including image-only messages—ahead of that item. Text accounting follows Codex's UTF-8-byte approximation
of four bytes per token. Codex contextual user fragments (for example environment, AGENTS, shell-command, and internal
context wrappers) are removed before budgeting, while visible hook prompts remain eligible for retention.

Codex refreshes dynamic developer, permissions, and environment context instead of treating stale prompt items as
authoritative. The extension places the current prompt context after the compacted window and before the live user tail.

The endpoint migration, public-API distinction, request/response flow, and operational diagnosis steps are recorded in
[`codex-remote-compaction-v2.md`](codex-remote-compaction-v2.md).

Primary evidence:

- [Codex Responses compaction v2 implementation](https://github.com/openai/codex/pull/27573)
- [Pinned v2 replacement-history implementation and retention tests](https://github.com/openai/codex/blob/0b768f5016684ccf0266aef513ff7f7bdfcc5aa2/codex-rs/core/src/compact_remote_v2.rs)
- Earlier replay-layout evidence pinned to OpenAI Codex commit
  [`966932124c243aab71719c269d79305844f35814`](https://github.com/openai/codex/tree/966932124c243aab71719c269d79305844f35814):

  - [`process_compacted_history` removes stale developer context](https://github.com/openai/codex/blob/966932124c243aab71719c269d79305844f35814/codex-rs/core/src/compact_remote.rs#L270-L320)
  - [Normal post-compaction layout: compaction, fresh developer/context, user](https://github.com/openai/codex/blob/966932124c243aab71719c269d79305844f35814/codex-rs/core/tests/suite/snapshots/all__suite__compact_remote__remote_manual_compact_with_history_shapes.snap#L13-L17)
  - [Mid-turn layout can keep fresh context before the compaction item](https://github.com/openai/codex/blob/966932124c243aab71719c269d79305844f35814/codex-rs/core/tests/suite/snapshots/all__suite__compact_remote__remote_mid_turn_compaction_summary_only_reinjects_context_shapes.snap#L14-L17)

Pi's normal post-compaction provider request corresponds to the first layout. The fallback-summary injection path keeps
fresh context before the older compacted window, corresponding to the mid-turn case.

## xAI: `xai-compaction-head`

The official xAI guide says its compact endpoint returns one compaction item, that the item becomes the new head/start,
and that clients append new user turns after it without pruning or reordering the compact output. The extension therefore:

1. folds the current Pi system prompt into the first compact request's input;
2. preserves the complete compact output verbatim;
3. removes fresh top-level/system/developer prompt envelopes during replay; and
4. appends only the live post-compaction tail.

Primary evidence:

- [Live xAI context compaction guide](https://docs.x.ai/developers/advanced-api-usage/context-compaction)
- [Captured Markdown](upstream/xai-context-compaction.md)

### Live characterization

On 2026-07-18, authenticated `grok-4.5` tests found that `/responses` and `/responses/compact` accepted system or
developer items before and after a compaction item. This means "head" is not currently a hard input-index validation.
However, conflicting fresh `system`, `developer`, and top-level `instructions` values were ignored whenever a compacted
window was present, while identical controls without compaction followed them. This empirical result supports following
the documented head-and-live-tail contract, but it is not treated as a stable primary-source guarantee.

## Evidence drift

Official documentation snapshots and their hashes live under [`docs/upstream`](upstream/README.md). Run:

```bash
bun run upstream:check
```

The command fetches the official Markdown versions and prints a diff without changing the committed baseline. Update
the snapshots only after reviewing whether policy code and tests must change.
