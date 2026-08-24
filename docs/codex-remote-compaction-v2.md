# Codex remote compaction v2 migration note

This note records why OpenAI Codex subscription compaction does not use the standalone compact URL, how the current
protocol works, and how to diagnose a future regression without rediscovering the contract from scratch.

## Endpoint distinction

Do not treat the public OpenAI API and the Codex subscription backend as one endpoint contract.

| Surface | Endpoint or mechanism | Status observed on 2026-08-24 |
|---|---|---|
| Public OpenAI API, standalone | `POST https://api.openai.com/v1/responses/compact` | Publicly documented and supported |
| Public OpenAI API, server-side | Normal `POST /v1/responses` with `context_management` and `compact_threshold` | Publicly documented and supported |
| Codex subscription backend, legacy | `POST /backend-api/codex/responses/compact` | Returned HTTP 404 for an authenticated Codex request |
| Codex subscription backend, v2 | Normal `POST /backend-api/codex/responses` with a `compaction_trigger` | Used by current Codex remote compaction v2 |

The observed 404 does **not** establish that OpenAI deprecated the public `/v1/responses/compact` API. It establishes
only that the analogous internal Codex backend route was unavailable to the authenticated Codex client. No formal
deprecation notice for that internal route was found, and internal ChatGPT/Codex routes should not be assumed stable.

## Codex v2 request and response

For manual or overflow compaction, the extension serializes the current conversation as Responses input and sends an
otherwise normal streamed Codex Responses request. Conceptually, the relevant additions are:

```http
POST /backend-api/codex/responses
x-codex-beta-features: remote_compaction_v2
```

```json
{
  "input": [
    "...current Responses input items...",
    { "type": "compaction_trigger" }
  ],
  "stream": true,
  "store": false
}
```

Codex installation and window identity headers are also supplied. The response is an SSE stream. The client rejects
errors, malformed or truncated streams, a stream without `response.completed`, and any result that does not contain
exactly one non-empty item of this shape:

```json
{
  "type": "compaction",
  "encrypted_content": "...opaque OpenAI-managed state..."
}
```

Other output items may be present, but they are not installed as the compaction checkpoint.

## Replacement history and replay

Following the pinned Codex implementation, the extension constructs the replacement window from:

1. recent eligible real user messages, newest first for budgeting, up to approximately 64,000 tokens;
2. retained input images, with image-only messages charged at least one approximate token; and
3. the single opaque compaction item.

The approximation is UTF-8 byte length divided by four. A message that crosses the remaining budget is middle-truncated
using the Codex-style marker. Context wrappers such as environment, AGENTS, skill, shell-command, subagent, aborted-turn,
and internal context are removed before retention budgeting; visible hook prompts remain eligible.

On a later model turn, the extension replays the retained messages and opaque item, injects fresh current Pi/Codex
developer and environment context, and appends the live post-compaction tail. OpenAI interprets the opaque item and can
continue from state that is no longer represented as ordinary assistant and tool-call history.

Pi displays `[OpenAI native compaction checkpoint]` as a human-readable shim summary because Pi requires summary text
for a compaction entry. That string is only a marker. The real provider checkpoint is the structured compacted window
stored in the compaction entry's details.

## Two separate encryption layers

When `pi-model-relay-e2ee` is used, two unrelated protections are involved:

- **Relay E2EE:** AES-256-GCM protects the complete compact request, response, and replay plan between the Pi client and
  the authenticated relay host.
- **OpenAI opaque state:** the compaction item's `encrypted_content` is provider-authored state that clients preserve but
  cannot interpret.

The relay decrypts its transport envelope on the authenticated host, calls Codex, normalizes the v2 stream into the
extension's compact-response contract, and encrypts that complete result back to the client. It does not decrypt or
summarize OpenAI's opaque compaction item.

## Regression diagnosis

If `/compact` unexpectedly creates a normal textual Pi summary:

1. Confirm this extension is installed and enabled, then run `/reload` after an update.
2. With the relay, verify `/health` advertises `nativeCompaction: true` and
   `nativeCompactionProtocols.codex: "responses_compaction_v2"`.
3. Look for the visible warning `native compaction failed (...); falling back to Pi summary compaction.`
4. Enable redacted debug artifacts as described in the README and inspect the native compact failure before retrying.
5. Treat a request to `/backend-api/codex/responses/compact`, especially one returning 404, as evidence of stale legacy
   routing. Codex v2 must use the normal `/backend-api/codex/responses` streaming route.
6. Do not substitute the public API-key endpoint for a Codex subscription/OAuth request; they are different auth and
   endpoint contracts.
7. After a native checkpoint succeeds, send a follow-up that asks for a distinctive pre-compaction fact. This verifies
   replay rather than merely checking that the compaction request returned 200.

## Primary evidence

- [OpenAI compaction guide](https://developers.openai.com/api/docs/guides/compaction), also captured in
  [`upstream/openai-compaction.md`](upstream/openai-compaction.md)
- [Public Responses compact endpoint](https://developers.openai.com/api/reference/resources/responses/methods/compact)
- [Pinned Codex remote compaction v2 implementation and retention tests](https://github.com/openai/codex/blob/0b768f5016684ccf0266aef513ff7f7bdfcc5aa2/codex-rs/core/src/compact_remote_v2.rs)
- [Provider replay contracts](provider-compaction-contracts.md)
