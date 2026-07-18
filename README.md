# @jordyvd/pi-openai-compaction

A distributable Pi extension package that replays **OpenAI-compatible native standalone compaction** windows without patching Pi core.

This package preserves the raw compacted window returned by a provider's compact endpoint, stores it in Pi compaction entry details, and rewrites later supported Responses requests according to the provider's replay requirements.

Public OpenAI replay (`canonical-window`):

- complete stored compacted window, unchanged and in provider order
- live post-compaction tail

OpenAI Codex replay (`codex-fresh-context`):

- stored compacted window with stale returned system/developer items removed
- fresh current Pi/Codex prompt context
- live post-compaction tail

xAI replay (`xai-compaction-head`):

- complete singleton compact output as the new conversation head
- live post-compaction tail

See **[Provider compaction contracts](docs/provider-compaction-contracts.md)** for the exact layouts, primary-source
justification, captured upstream documentation, and drift-check procedure.

## Supported scope

This package is intentionally narrow.

- **Minimum Pi version:** `@earendil-works/pi-coding-agent >= 0.79.10`
- **Providers:** `openai`, `openai-codex`, `xai` (currently Grok 4.5), plus providers that register a native-compaction transport adapter
- **APIs:** `openai-responses`, `openai-codex-responses`
- **Failure mode:** fail open back to normal Pi behavior
- **Persistence model:** store the raw compacted window in `CompactionEntry.details`

The `pi-model-relay-e2ee` Pi extension registers such an adapter on a per-model basis. Its compact request,
compact response, and opaque replay plan remain inside the relay's authenticated
encryption protocol; the relay applies replay only after constructing the real
provider Responses payload on the authenticated host.

xAI documents its compaction item as the new conversation head. The extension
therefore moves the initial system prompt into the compact input and omits fresh
system/developer preambles when replaying an xAI checkpoint. Live testing found
that other physical orderings are accepted but fresh prompt envelopes are ignored;
the documented contract, rather than input-index validation, is the reason for
this policy.

## How it works

The extension uses two hooks:

1. `session_before_compact`
- serialize the current Pi session into an OpenAI Responses-compatible compact request
- persist Pi's compaction `reason` / `willRetry` metadata with the native checkpoint
- for overflow compactions that Pi will retry, omit the failed terminal assistant leaf so the native compacted window matches the retry context
   - call the compact endpoint
   - validate and persist the returned compacted window in the compaction entry details
   - if native compact fails after a prior native compact, keep that prior opaque window available for Pi's fallback summarizer
2. `before_provider_request`
   - intercept the next supported Responses request
   - replace Pi's summary-oriented replay with native replay
   - tolerate omitted kept windows, pending live input, and Pi fallback compactions after an older native compact
3. `session_compact` / `context`
   - add a visible native-compaction marker to the session
   - keep that marker out of LLM context and replay payloads
   - prepare encrypted replay plans for custom transports whose provider payload is built on another host

The extension does not schedule continuations or retries. It relies on Pi core's
`willRetry` coordination so packages such as `pi-codex-goals` and `pi-retry` can
avoid duplicate post-compaction work while Pi is already retrying an overflowed
turn.

## Install

From a checkout of this repo:

```bash
git clone https://github.com/jordyvandomselaar/pi-codex-compaction.git
cd pi-codex-compaction
pi install .
```

Try without installing from the repo root:

```bash
pi -e .
```

This extension relies on Pi's `modelRegistry.getApiKeyAndHeaders(model)` API introduced in `0.63.0`, so older Pi versions are not supported.

After installation, run:

```text
/reload
```

## Configuration

Settings resolve in this order, with later layers overriding earlier ones:

1. package-local `settings.json`
2. global `~/.pi/agent/settings.json` under `openaiNativeCompaction`
3. project `<cwd>/.pi/settings.json` under `openaiNativeCompaction`
4. environment variables with the `PI_OPENAI_NATIVE_COMPACTION_` prefix

Default package settings:

```json
{
  "enabled": true,
  "debug": false,
  "logProviderPayloads": false,
  "logCompactResponses": false,
  "redactSensitiveData": true,
  "compactRequestTimeoutMs": 120000,
  "artifactRoot": "~/.pi/agent/artifacts/openai-native-compaction",
  "supportedProviders": ["openai", "openai-codex", "xai"],
  "supportedApis": ["openai-responses", "openai-codex-responses"],
  "notifyOnLoad": false
}
```

Useful global override example:

```json
{
  "openaiNativeCompaction": {
    "enabled": true,
    "debug": true,
    "logProviderPayloads": true,
    "logCompactResponses": true,
    "redactSensitiveData": true
  }
}
```

Available environment overrides:

- `PI_OPENAI_NATIVE_COMPACTION_ENABLED`
- `PI_OPENAI_NATIVE_COMPACTION_DEBUG`
- `PI_OPENAI_NATIVE_COMPACTION_LOG_PROVIDER_PAYLOADS`
- `PI_OPENAI_NATIVE_COMPACTION_LOG_COMPACT_RESPONSES`
- `PI_OPENAI_NATIVE_COMPACTION_REDACT_SENSITIVE_DATA`
- `PI_OPENAI_NATIVE_COMPACTION_ARTIFACT_ROOT`
- `PI_OPENAI_NATIVE_COMPACTION_SUPPORTED_PROVIDERS`
- `PI_OPENAI_NATIVE_COMPACTION_SUPPORTED_APIS`
- `PI_OPENAI_NATIVE_COMPACTION_NOTIFY_ON_LOAD`
- `PI_OPENAI_NATIVE_COMPACTION_COMPACT_REQUEST_TIMEOUT_MS`

## Debug artifacts

Artifacts are written per session under:

```text
~/.pi/agent/artifacts/openai-native-compaction/sessions/<session-id>/
```

Subdirectories:

- `provider-requests/`
- `compact-responses/`
- `compaction-events/`
- `lifecycle/`

Recommended troubleshooting flow:

1. enable `debug: true`
2. enable `logProviderPayloads: true`
3. keep `redactSensitiveData: true`
4. `/reload`
5. run `/compact` and then send a follow-up message
6. inspect the newest artifact in the session directory

## Package structure

```text
package-root/
├── index.ts                    # package entrypoint declared in package.json
├── settings.json               # package-local defaults
├── src/
│   ├── extension-runtime.ts    # hook registration and top-level wiring
│   ├── settings.ts             # layered settings loader + env overrides
│   ├── transport.ts            # opt-in custom-provider compact/replay transport registry
│   ├── compaction-output.ts    # compact endpoint output sanitization helpers
│   ├── debug.ts                # artifact writing + redaction helpers
│   ├── runtime.ts              # provider/api/model/baseUrl/apiKey resolution
│   ├── supported-environment.ts
│   ├── types.ts                # settings + persisted native-compaction types
│   ├── details-store.ts        # latest-valid native compaction lookup helpers
│   ├── serializer.ts           # compaction input serialization helpers
│   ├── compact-client.ts       # compact endpoint client
│   └── payload-rewrite.ts      # native replay rewrite logic
├── src/unit.test.ts
├── src/validation.test.ts
└── test/pi-smoke.test.ts
```

## Tests

```bash
git clone https://github.com/jordyvandomselaar/pi-codex-compaction.git
cd pi-codex-compaction
bun test
bun test --coverage --coverage-reporter=text --coverage-reporter=lcov
bun test ./test/pi-smoke.test.ts
```
