import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
	NativeCompactionRequestBody,
	ResponsesInputItem,
} from "./serializer.ts";

const RETAINED_USER_MESSAGE_TOKEN_BUDGET = 64_000;
const APPROX_BYTES_PER_TOKEN = 4;
const REMOTE_COMPACTION_V2_FEATURE = "remote_compaction_v2";
const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTEXTUAL_USER_PREFIXES = [
	"# AGENTS.md instructions for ",
	"<user_instructions>",
	"<environment_context>",
	"<skill>",
	"<user_shell_command>",
	"<turn_aborted>",
	"<subagent_notification>",
	"<codex_internal_context",
	"<goal_context>",
] as const;

type JsonRecord = Record<string, unknown>;

export type CodexRemoteCompactionV2Result = {
	compactionItem: JsonRecord;
	response: JsonRecord;
};

function isRecord(value: unknown): value is JsonRecord {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function clone<T>(value: T): T {
	return structuredClone(value);
}

function isTextContentPart(
	value: unknown,
): value is JsonRecord & { text: string } {
	return (
		isRecord(value) &&
		(value.type === "input_text" || value.type === "output_text") &&
		typeof value.text === "string"
	);
}

function isImageContentPart(value: unknown): value is JsonRecord {
	return isRecord(value) && value.type === "input_image";
}

function approximateTextTokens(text: string): number {
	return Math.ceil(Buffer.byteLength(text, "utf8") / APPROX_BYTES_PER_TOKEN);
}

function isHookPromptText(text: string): boolean {
	const trimmed = text.trim();
	return (
		/^<hook_prompt\s+hook_run_id="[^"]+">/.test(trimmed) &&
		trimmed.endsWith("</hook_prompt>")
	);
}

function isContextualUserText(text: string): boolean {
	const trimmed = text.trim();
	if (CONTEXTUAL_USER_PREFIXES.some((prefix) => trimmed.startsWith(prefix)))
		return true;
	const external = trimmed.match(/^<external_([^>]+)>/);
	if (external?.[1] && trimmed.endsWith(`</external_${external[1]}>`))
		return true;
	if (
		trimmed.startsWith("Warning: apply_patch was requested via ") &&
		trimmed.endsWith("Use the apply_patch tool instead of exec_command.")
	)
		return true;
	return (
		trimmed.startsWith(
			"Warning: Your account was flagged for potentially high-risk cyber activity",
		) ||
		trimmed.startsWith(
			"Warning: The maximum number of unified exec processes you can keep open is",
		)
	);
}

function isRealUserMessage(item: unknown): item is JsonRecord {
	if (!isRecord(item) || item.role !== "user") return false;
	if (typeof item.content === "string") {
		return (
			item.content.trim().length > 0 && !isContextualUserText(item.content)
		);
	}
	if (!Array.isArray(item.content)) return false;
	const textParts = item.content.filter(isTextContentPart);
	const hasHookPrompt = textParts.some((part) => isHookPromptText(part.text));
	if (hasHookPrompt) {
		return (
			item.content.every(isTextContentPart) &&
			textParts.every(
				(part) =>
					isHookPromptText(part.text) || isContextualUserText(part.text),
			)
		);
	}
	if (textParts.some((part) => isContextualUserText(part.text))) return false;
	return item.content.some(
		(part) =>
			(isTextContentPart(part) && part.text.trim().length > 0) ||
			isImageContentPart(part),
	);
}

function approximateMessageTokens(item: JsonRecord): number {
	if (typeof item.content === "string") {
		return Math.max(1, approximateTextTokens(item.content));
	}
	if (!Array.isArray(item.content)) return 1;
	const tokens = item.content.reduce(
		(sum, part) =>
			sum + (isTextContentPart(part) ? approximateTextTokens(part.text) : 0),
		0,
	);
	return Math.max(1, tokens);
}

function truncateTextToTokenBudget(text: string, maxTokens: number): string {
	const maxBytes = Math.max(0, maxTokens * APPROX_BYTES_PER_TOKEN);
	const totalBytes = Buffer.byteLength(text, "utf8");
	if (totalBytes <= maxBytes) return text;

	const leftBudget = Math.floor(maxBytes / 2);
	const rightBudget = maxBytes - leftBudget;
	let prefix = "";
	let prefixBytes = 0;
	for (const character of text) {
		const bytes = Buffer.byteLength(character, "utf8");
		if (prefixBytes + bytes > leftBudget) break;
		prefix += character;
		prefixBytes += bytes;
	}

	let suffix = "";
	let suffixBytes = 0;
	for (const character of Array.from(text).reverse()) {
		const bytes = Buffer.byteLength(character, "utf8");
		if (suffixBytes + bytes > rightBudget) break;
		suffix = `${character}${suffix}`;
		suffixBytes += bytes;
	}
	const removedTokens = Math.ceil(
		Math.max(0, totalBytes - maxBytes) / APPROX_BYTES_PER_TOKEN,
	);
	return `${prefix}…${removedTokens} tokens truncated…${suffix}`;
}

function truncateUserMessage(
	item: JsonRecord,
	maxTokens: number,
): JsonRecord | undefined {
	if (maxTokens <= 0) return undefined;
	if (typeof item.content === "string") {
		const content = truncateTextToTokenBudget(item.content, maxTokens);
		return content ? { ...clone(item), content } : undefined;
	}
	if (!Array.isArray(item.content)) return clone(item);

	let remainingTokens = maxTokens;
	const content: unknown[] = [];
	for (const part of item.content) {
		if (!isTextContentPart(part)) {
			content.push(clone(part));
			continue;
		}
		if (remainingTokens === 0) continue;
		const tokenCount = approximateTextTokens(part.text);
		const text =
			tokenCount <= remainingTokens
				? part.text
				: truncateTextToTokenBudget(part.text, remainingTokens);
		remainingTokens = Math.max(0, remainingTokens - tokenCount);
		if (text) content.push({ ...clone(part), text });
	}
	return content.length > 0 ? { ...clone(item), content } : undefined;
}

function truncateRetainedUserMessages(
	items: JsonRecord[],
	maxTokens: number,
): JsonRecord[] {
	let remainingTokens = maxTokens;
	const retainedReversed: JsonRecord[] = [];
	for (const item of [...items].reverse()) {
		if (remainingTokens === 0) break;
		const tokenCount = approximateMessageTokens(item);
		if (tokenCount <= remainingTokens) {
			retainedReversed.push(clone(item));
			remainingTokens -= tokenCount;
			continue;
		}
		const truncated = truncateUserMessage(item, remainingTokens);
		if (truncated) retainedReversed.push(truncated);
		remainingTokens = 0;
	}
	return retainedReversed.reverse();
}

function eventErrorMessage(event: JsonRecord, fallback: string): string {
	if (typeof event.message === "string" && event.message.trim())
		return event.message;
	if (
		isRecord(event.error) &&
		typeof event.error.message === "string" &&
		event.error.message.trim()
	) {
		return event.error.message;
	}
	return fallback;
}

function resolveCodexInstallationId(): string {
	const codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
	try {
		const installationId = readFileSync(
			join(codexHome, "installation_id"),
			"utf8",
		).trim();
		if (UUID_RE.test(installationId)) return installationId.toLowerCase();
	} catch {
		// This identity header is a parity hint; a process-local UUID is a safe fallback.
	}
	return randomUUID();
}

const CODEX_INSTALLATION_ID = resolveCodexInstallationId();

export function buildCodexRemoteCompactionV2Url(baseUrl: string): string {
	const normalized = baseUrl.trim().replace(/\/+$/, "");
	if (normalized.endsWith("/codex/responses")) return normalized;
	if (normalized.endsWith("/codex")) return `${normalized}/responses`;
	return `${normalized}/codex/responses`;
}

export function applyCodexRemoteCompactionV2Headers(
	headers: Headers,
	options: { sessionId?: string; installationId?: string } = {},
): void {
	const features = (headers.get("x-codex-beta-features") ?? "")
		.split(",")
		.map((value) => value.trim())
		.filter(Boolean);
	if (!features.includes(REMOTE_COMPACTION_V2_FEATURE))
		features.push(REMOTE_COMPACTION_V2_FEATURE);
	headers.set("x-codex-beta-features", features.join(","));
	headers.set(
		"x-codex-installation-id",
		options.installationId ?? CODEX_INSTALLATION_ID,
	);
	headers.set("accept", "text/event-stream");
	if (options.sessionId) {
		headers.set("session_id", options.sessionId);
		headers.set("x-codex-window-id", `${options.sessionId}:0`);
	}
}

export function buildCodexRemoteCompactionV2Request(
	request: NativeCompactionRequestBody,
	sessionId?: string,
): NativeCompactionRequestBody & JsonRecord {
	const source = request as NativeCompactionRequestBody & JsonRecord;
	const include = Array.isArray(source.include)
		? source.include.filter(
				(value): value is string => typeof value === "string",
			)
		: [];
	if (!include.includes("reasoning.encrypted_content"))
		include.push("reasoning.encrypted_content");
	return {
		...clone(source),
		input: [...source.input.map(clone), { type: "compaction_trigger" }],
		stream: true,
		store: false,
		include,
		...(source.tool_choice === undefined ? { tool_choice: "auto" } : {}),
		...(source.prompt_cache_key === undefined && sessionId
			? { prompt_cache_key: sessionId }
			: {}),
	};
}

export function buildCodexRemoteCompactionV2History(
	input: readonly ResponsesInputItem[],
	compactionItem: unknown,
): JsonRecord[] {
	if (
		!isRecord(compactionItem) ||
		compactionItem.type !== "compaction" ||
		typeof compactionItem.encrypted_content !== "string" ||
		compactionItem.encrypted_content.length === 0
	) {
		throw new Error(
			"Codex remote compaction v2 did not return a compaction item",
		);
	}
	const retainedUsers = input.filter(isRealUserMessage);
	return [
		...truncateRetainedUserMessages(
			retainedUsers,
			RETAINED_USER_MESSAGE_TOKEN_BUDGET,
		).map((item) =>
			item.type === "message" ? item : { type: "message", ...item },
		),
		clone(compactionItem),
	];
}

export function parseCodexRemoteCompactionV2Sse(
	text: string,
): CodexRemoteCompactionV2Result {
	const blocks = text
		.replace(/\r\n/g, "\n")
		.replace(/\r/g, "\n")
		.split(/\n\n+/);
	const events: unknown[] = [];
	for (const block of blocks) {
		const data = block
			.split("\n")
			.filter((line) => line.startsWith("data:"))
			.map((line) => line.slice(5).trimStart())
			.join("\n")
			.trim();
		if (!data || data === "[DONE]") continue;
		try {
			events.push(JSON.parse(data));
		} catch {
			throw new Error("Codex remote compaction v2 returned malformed SSE data");
		}
	}

	let completedResponse: JsonRecord | undefined;
	const compactionItems: JsonRecord[] = [];
	for (const event of events) {
		if (!isRecord(event)) continue;
		if (event.type === "error") {
			throw new Error(
				`Codex remote compaction v2 failed: ${eventErrorMessage(event, "Unknown Responses API error")}`,
			);
		}
		if (event.type === "response.failed") {
			const response = isRecord(event.response) ? event.response : {};
			throw new Error(
				`Codex remote compaction v2 failed: ${eventErrorMessage(response, "Response failed")}`,
			);
		}
		if (
			event.type === "response.output_item.done" &&
			isRecord(event.item) &&
			event.item.type === "compaction"
		) {
			compactionItems.push(event.item);
		}
		if (event.type === "response.completed" && isRecord(event.response))
			completedResponse = event.response;
	}

	if (!completedResponse)
		throw new Error(
			"Codex remote compaction v2 stream ended before response.completed",
		);
	if (compactionItems.length !== 1) {
		throw new Error(
			`Codex remote compaction v2 expected exactly one compaction item, got ${compactionItems.length}`,
		);
	}
	const compactionItem = compactionItems[0];
	if (!compactionItem)
		throw new Error("Codex remote compaction item disappeared");
	return {
		compactionItem: clone(compactionItem),
		response: clone(completedResponse),
	};
}

export function normalizeCodexRemoteCompactionV2Response(
	request: NativeCompactionRequestBody,
	parsed: CodexRemoteCompactionV2Result,
): JsonRecord {
	return {
		...(typeof parsed.response.id === "string"
			? { id: parsed.response.id }
			: {}),
		object: "response.compaction",
		...(parsed.response.created_at !== undefined
			? { created_at: parsed.response.created_at }
			: {}),
		output: buildCodexRemoteCompactionV2History(
			request.input,
			parsed.compactionItem,
		),
		...(parsed.response.usage !== undefined
			? { usage: parsed.response.usage }
			: {}),
	};
}
