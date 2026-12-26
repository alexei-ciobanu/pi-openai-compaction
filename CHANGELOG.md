# Changelog

## [0.9.0]

First independently versioned GitHub update since v0.8.0.

- Support Codex Responses compaction v2 and custom transports, including encrypted relays.
- Apply distinct replay rules for OpenAI, Codex and xAI.
- Preserve current Codex tool definitions and incremental prompt updates without replaying already compacted history.
- Skip Pi system messages when serializing conversation history.
- Run provider documentation checks manually with `bun run upstream:check`.

Existing GitHub installations keep the same source. No reinstall is needed.
