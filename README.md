# pi-openai-compaction

A [Pi](https://pi.dev) extension that uses providers' native Responses compaction APIs instead of
replacing compacted history with a text summary.

Alexei Ciobanu maintains this fork of [Jordy Van Domselaar's original extension](https://github.com/unstableneutron/pi-openai-compaction).
Install it directly from GitHub. The version in `package.json` tracks [changes to this fork](CHANGELOG.md), not npm releases.

Supported providers:

| Provider | Replay behavior |
|---|---|
| OpenAI API | Replays the provider's canonical compacted window unchanged. |
| OpenAI Codex | Uses Responses compaction v2, removes stale prompt context, and injects the current Pi/Codex context. |
| xAI | Replays the compacted item as the new conversation head. |
| [`pi-model-relay-e2ee`](https://github.com/alexei-ciobanu/pi-model-relay-e2ee) | Performs the applicable policy on the authenticated relay host. |

The provider-specific rules, primary sources, and captured documentation are in
[`docs/provider-compaction-contracts.md`](docs/provider-compaction-contracts.md).

## Install this fork

Requires `@earendil-works/pi-coding-agent >= 0.79.10`.

```bash
pi install git:github.com/alexei-ciobanu/pi-openai-compaction
```

Then run `/reload` in an existing Pi session, or restart Pi.

Install either this fork or the upstream package—not both. If upstream is already installed, find its source with
`pi list`, remove it with `pi remove <source>`, and then install the command above. To pull future changes from this
fork, run:

```bash
pi update git:github.com/alexei-ciobanu/pi-openai-compaction
```

To try the extension without installing it:

```bash
pi -e git:github.com/alexei-ciobanu/pi-openai-compaction
```

## What it does

When Pi compacts a supported model's context, the extension:

1. sends the current conversation through the provider's native compaction protocol;
2. stores the returned opaque compacted window in Pi's compaction entry;
3. replaces Pi's summary-based history on subsequent requests with the provider-specific replay layout; and
4. falls back to normal Pi compaction if native compaction is unavailable or fails.

Codex compaction uses a streamed normal Responses request with a trailing `compaction_trigger` and the
`remote_compaction_v2` feature. OpenAI API and xAI models continue to use their documented standalone compact endpoints.
When native compaction fails, the extension displays a warning before allowing Pi's summary compaction fallback.

The public OpenAI `/v1/responses/compact` endpoint and the Codex subscription backend are different contracts. See the
[`Codex remote compaction v2 migration note`](docs/codex-remote-compaction-v2.md) for the endpoint distinction, wire
flow, opaque-checkpoint behavior, encryption layers, and a diagnosis checklist for unexpected Pi fallback.

It works for manual `/compact` operations and Pi's automatic overflow compaction. It does not schedule retries or
continuations itself.

Built-in support covers the `openai`, `openai-codex`, and `xai` providers using the `openai-responses` or
`openai-codex-responses` API families. Custom providers can register a native-compaction transport adapter; this is how
`pi-model-relay-e2ee` keeps compact requests, responses, and replay plans inside its encrypted protocol.

## Configuration

The extension is enabled by default. Global settings go in `~/.pi/agent/settings.json`:

```json
{
  "openaiNativeCompaction": {
    "enabled": true,
    "debug": false,
    "logProviderPayloads": false,
    "logCompactResponses": false,
    "redactSensitiveData": true
  }
}
```

Project settings can use the same block in `<project>/.pi/settings.json`. Environment overrides use the
`PI_OPENAI_NATIVE_COMPACTION_` prefix; the complete defaults are in [`settings.json`](settings.json).

## Troubleshooting

For a single diagnostic run, enable `debug`, `logProviderPayloads`, and `logCompactResponses` while leaving
`redactSensitiveData` enabled. Reload Pi, run `/compact`, send a follow-up message, and inspect:

```text
~/.pi/agent/artifacts/openai-native-compaction/sessions/<session-id>/
```

Provider payloads can still contain sensitive conversation data. Disable payload logging again after troubleshooting
and review artifacts before sharing them.

## Development

```bash
git clone https://github.com/alexei-ciobanu/pi-openai-compaction.git
cd pi-openai-compaction
bun test
bun run test:pi
```

Official OpenAI and xAI Markdown documentation is committed under [`docs/upstream`](docs/upstream/README.md). Check
for silent upstream changes with:

```bash
bun run upstream:check
```

Only update the snapshots after reviewing the diff and confirming whether the implementation, tests, or provider
contract documentation must change:

```bash
bun run upstream:update
```
