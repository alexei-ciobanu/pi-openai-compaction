import { afterEach, expect, mock, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { executeNativeCompaction } from "./compact-client.ts?unit-client";
import { writeDebugArtifact } from "./debug";
import {
	applyNativeCompactionRequestTemplate,
	createNativeCompactionRequestTemplate,
	isMatchingNativeCompactionRequestTemplate,
} from "./request-template";
import { buildCompactUrl, resolveNativeCompactionEnvironment } from "./runtime";
import { loadExtensionSettings } from "./settings.ts?unit-settings";
import { DEFAULT_EXTENSION_SETTINGS } from "./types";

const baseModel = {
	provider: "openai",
	api: "openai-responses",
	id: "gpt-5-mini",
	name: "gpt-5-mini",
	baseUrl: "https://api.openai.com/v1",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100000,
	maxTokens: 1000,
};

let serializerImportCounter = 0;

async function loadSerializerModule() {
	mock.module("@earendil-works/pi-coding-agent", () => ({
		convertToLlm: (messages: unknown[]) => messages,
	}));
	return import(`./serializer.ts?unit=${serializerImportCounter++}`);
}

async function loadPayloadRewriteModule() {
	mock.module("@earendil-works/pi-coding-agent", () => ({
		convertToLlm: (messages: unknown[]) => messages,
	}));
	return import(`./payload-rewrite.ts?unit=${serializerImportCounter++}`);
}

function createJwtWithAccountId(accountId: string): string {
	const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
	const payload = Buffer.from(
		JSON.stringify({
			"https://api.openai.com/auth": {
				chatgpt_account_id: accountId,
			},
		}),
	).toString("base64url");
	return `${header}.${payload}.signature`;
}

afterEach(() => {
	serializerImportCounter = 0;
	mock.restore();
});

test("buildCompactUrl uses codex compact path for openai-codex responses", () => {
	expect(buildCompactUrl("https://api.openai.com/v1", "openai-responses")).toBe(
		"https://api.openai.com/v1/responses/compact",
	);
	expect(buildCompactUrl("https://chatgpt.com/backend-api", "openai-codex-responses")).toBe(
		"https://chatgpt.com/backend-api/codex/responses/compact",
	);
	expect(buildCompactUrl("https://chatgpt.com/backend-api/codex", "openai-codex-responses")).toBe(
		"https://chatgpt.com/backend-api/codex/responses/compact",
	);
	expect(buildCompactUrl("https://chatgpt.com/backend-api/codex/responses", "openai-codex-responses")).toBe(
		"https://chatgpt.com/backend-api/codex/responses/compact",
	);
});

test("request template keeps only Codex v1 compact body fields", () => {
	const payload = {
		model: baseModel.id,
		instructions: "stale instructions must not be cached",
		input: [{ role: "user", content: [{ type: "input_text", text: "stale input must not be cached" }] }],
		tools: [{ type: "function", name: "lookup" }],
		parallel_tool_calls: false,
		reasoning: { effort: "high" },
		service_tier: "priority",
		prompt_cache_key: "cache-key",
		text: { verbosity: "low" },
		stream: true,
		store: true,
		include: ["reasoning.encrypted_content"],
		tool_choice: "auto",
		client_metadata: { source: "normal-response" },
		max_output_tokens: 1000,
		temperature: 0.4,
		previous_response_id: "resp_previous",
		prompt_cache_retention: "24h",
	};

	const template = createNativeCompactionRequestTemplate({
		identity: {
			provider: baseModel.provider,
			api: baseModel.api,
			model: baseModel.id,
			baseUrl: baseModel.baseUrl,
			sessionId: " session-template ",
		},
		payload,
	});

	expect(template).toEqual({
		identity: {
			provider: baseModel.provider,
			api: baseModel.api,
			model: baseModel.id,
			baseUrl: baseModel.baseUrl,
			sessionId: "session-template",
		},
		fields: {
			tools: payload.tools,
			parallel_tool_calls: false,
			reasoning: payload.reasoning,
			service_tier: "priority",
			prompt_cache_key: "cache-key",
			text: payload.text,
		},
	});
	expect(JSON.stringify(template?.fields)).not.toContain("stale instructions must not be cached");
	expect(JSON.stringify(template?.fields)).not.toContain("stale input must not be cached");
	expect(Object.hasOwn(template?.fields ?? {}, "stream")).toBe(false);
	expect(Object.hasOwn(template?.fields ?? {}, "store")).toBe(false);
	expect(Object.hasOwn(template?.fields ?? {}, "include")).toBe(false);
	expect(Object.hasOwn(template?.fields ?? {}, "tool_choice")).toBe(false);
	expect(Object.hasOwn(template?.fields ?? {}, "client_metadata")).toBe(false);
	expect(Object.hasOwn(template?.fields ?? {}, "max_output_tokens")).toBe(false);
	expect(Object.hasOwn(template?.fields ?? {}, "temperature")).toBe(false);
	expect(Object.hasOwn(template?.fields ?? {}, "previous_response_id")).toBe(false);
	expect(Object.hasOwn(template?.fields ?? {}, "prompt_cache_retention")).toBe(false);
});

test("request template matching protects live compact model input and instructions", () => {
	const template = createNativeCompactionRequestTemplate({
		identity: {
			provider: baseModel.provider,
			api: baseModel.api,
			model: baseModel.id,
			baseUrl: baseModel.baseUrl,
			sessionId: "session-template",
		},
		payload: {
			model: baseModel.id,
			instructions: "cached instructions",
			input: [{ role: "user", content: "cached input" }],
			tools: [{ type: "function", name: "lookup" }],
			reasoning: { effort: "medium" },
		},
	});
	const liveRequest = {
		model: "live-model",
		instructions: "live instructions",
		input: [{ role: "user", content: [{ type: "input_text", text: "live input" }] }],
	};

	expect(
		isMatchingNativeCompactionRequestTemplate(template, {
			provider: baseModel.provider,
			api: baseModel.api,
			model: baseModel.id,
			baseUrl: baseModel.baseUrl,
			sessionId: "session-template",
		}),
	).toBe(true);
	expect(
		isMatchingNativeCompactionRequestTemplate(template, {
			provider: baseModel.provider,
			api: baseModel.api,
			model: "gpt-5-nano",
			baseUrl: baseModel.baseUrl,
			sessionId: "session-template",
		}),
	).toBe(false);
	expect(
		isMatchingNativeCompactionRequestTemplate(template, {
			provider: baseModel.provider,
			api: baseModel.api,
			model: baseModel.id,
			baseUrl: "https://api.openai.com/other",
			sessionId: "session-template",
		}),
	).toBe(false);
	expect(
		isMatchingNativeCompactionRequestTemplate(template, {
			provider: baseModel.provider,
			api: baseModel.api,
			model: baseModel.id,
			baseUrl: baseModel.baseUrl,
			sessionId: "different-session",
		}),
	).toBe(false);
	expect(applyNativeCompactionRequestTemplate(liveRequest as never, template)).toEqual({
		model: "live-model",
		instructions: "live instructions",
		input: [{ role: "user", content: [{ type: "input_text", text: "live input" }] }],
		tools: [{ type: "function", name: "lookup" }],
		reasoning: { effort: "medium" },
	});
});

test("resolveNativeCompactionEnvironment accepts authorization header without apiKey", async () => {
	const resolution = await resolveNativeCompactionEnvironment({
		model: {
			provider: "openai",
			api: "openai-responses",
			id: "gpt-5-mini",
			baseUrl: "https://api.openai.com/v1",
		},
		modelRegistry: {
			async getApiKeyAndHeaders() {
				return {
					ok: true,
					apiKey: undefined,
					headers: { authorization: "Bearer header-token" },
				};
			},
		},
	} as never);

	expect(resolution).toEqual({
		ok: true,
		runtime: expect.objectContaining({
			provider: "openai",
			api: "openai-responses",
			model: "gpt-5-mini",
			baseUrl: "https://api.openai.com/v1",
			apiKey: undefined,
			headers: { authorization: "Bearer header-token" },
		}),
	});
});

test("websocket responses api resolves to codex native compaction identity", async () => {
	const model = {
		...baseModel,
		provider: "openai-codex",
		api: "openai-websocket-responses",
		id: "gpt-5.5-fast",
		baseUrl: "https://chatgpt.com/backend-api",
	};
	const result = await resolveNativeCompactionEnvironment({
		model,
		modelRegistry: {
			getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "sk-test-native-compaction" }),
		},
	} as never);

	expect(result.ok).toBe(true);
	if (!result.ok) return;
	expect(result.runtime.api).toBe("openai-codex-responses");
	expect(result.runtime.apiFamily).toBe("openai-codex-responses");
	expect(result.runtime.compactUrl).toBe("https://chatgpt.com/backend-api/codex/responses/compact");
});

test("executeNativeCompaction propagates resolved request headers and codex auth headers", async () => {
	const token = createJwtWithAccountId("acct_123");
	let fetchArgs: { url?: string; init?: RequestInit } = {};
	globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
		fetchArgs = { url: String(url), init };
		return new Response(JSON.stringify({ output: [{ type: "compaction", encrypted_content: "opaque" }] }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}) as typeof fetch;

	const result = await executeNativeCompaction({
		sessionId: "session-compact-123",
		clientRequestId: "request-compact-456",
		runtime: {
			provider: "openai-codex",
			api: "openai-codex-responses",
			apiFamily: "openai-codex-responses",
			model: "gpt-5.1",
			baseUrl: "https://chatgpt.com/backend-api",
			apiKey: token,
			headers: {
				"x-test-model-header": "present",
				"x-test-runtime-header": "resolved",
			},
			compactPath: "codex/responses/compact",
			compactUrl: buildCompactUrl("https://chatgpt.com/backend-api", "openai-codex-responses"),
			replayPolicy: "codex-fresh-context",
			currentModel: {
				...baseModel,
				provider: "openai-codex",
				api: "openai-codex-responses",
				id: "gpt-5.1",
				name: "gpt-5.1",
				baseUrl: "https://chatgpt.com/backend-api",
			},
		},
		request: {
			model: "gpt-5.1",
			instructions: "compact this",
			input: [{ role: "user", content: [{ type: "input_text", text: "hello" }] }],
		},
	});

	expect(result.ok).toBe(true);
	expect(fetchArgs.url).toBe("https://chatgpt.com/backend-api/codex/responses/compact");
	const headers = new Headers(fetchArgs.init?.headers);
	expect(headers.get("x-test-model-header")).toBe("present");
	expect(headers.get("x-test-runtime-header")).toBe("resolved");
	expect(headers.get("authorization")).toBe(`Bearer ${token}`);
	expect(headers.get("chatgpt-account-id")).toBe("acct_123");
	expect(headers.get("originator")).toBe("pi");
	expect(headers.get("openai-beta")).toBe("responses=experimental");
	expect(headers.get("session_id")).toBe("session-compact-123");
	expect(headers.get("x-client-request-id")).toBe("request-compact-456");
	expect(headers.get("content-type")).toBe("application/json");
});

test("executeNativeCompaction uses a registered encrypted transport instead of direct fetch", async () => {
	let transportArgs: Record<string, unknown> | undefined;
	globalThis.fetch = mock(async () => {
		throw new Error("direct fetch must not be used");
	}) as typeof fetch;
	const compactTransport = {
		id: "test-encrypted-transport",
		provider: "pi-relay-e2ee",
		resolveModel: (model: string) =>
			model === "openai-codex/gpt-5.6-luna"
				? { apiFamily: "openai-codex-responses" as const, replayPolicy: "codex-fresh-context" as const }
				: undefined,
		async executeCompact(args: Record<string, unknown>) {
			transportArgs = args;
			return {
				status: 200,
				headers: { "content-type": "application/json" },
				bodyText: JSON.stringify({ id: "cmp_e2ee", output: [{ type: "compaction", encrypted_content: "opaque" }] }),
			};
		},
	};
	const result = await executeNativeCompaction({
		sessionId: "session-e2ee",
		clientRequestId: "request-e2ee",
		runtime: {
			provider: "pi-relay-e2ee",
			api: "openai-codex-responses",
			apiFamily: "openai-codex-responses",
			model: "openai-codex/gpt-5.6-luna",
			baseUrl: "http://127.0.0.1:8787",
			compactPath: "codex/responses/compact",
			compactUrl: "http://127.0.0.1:8787/codex/responses/compact",
			replayPolicy: "codex-fresh-context",
			compactTransport,
			currentModel: {
				...baseModel,
				provider: "pi-relay-e2ee",
				api: "pi-model-relay-e2ee-v2",
				id: "openai-codex/gpt-5.6-luna",
			},
		},
		request: { model: "openai-codex/gpt-5.6-luna", instructions: "compact", input: [] },
	});

	expect(result.ok).toBe(true);
	expect(transportArgs).toEqual(expect.objectContaining({
		model: "openai-codex/gpt-5.6-luna",
		sessionId: "session-e2ee",
		clientRequestId: "request-e2ee",
	}));
});

test("executeNativeCompaction aborts a stalled request at the configured timeout", async () => {
	globalThis.fetch = mock((_url: string | URL | Request, init?: RequestInit) =>
		new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
		}),
	) as typeof fetch;

	const result = await executeNativeCompaction({
		runtime: {
			provider: "openai",
			api: "openai-responses",
			apiFamily: "openai-responses",
			model: "gpt-5-mini",
			baseUrl: "https://api.openai.com/v1",
			apiKey: "sk-test",
			compactPath: "responses/compact",
			compactUrl: "https://api.openai.com/v1/responses/compact",
			replayPolicy: "canonical-window",
			currentModel: baseModel,
		},
		request: {
			model: "gpt-5-mini",
			instructions: "compact this",
			input: [],
		},
		settings: {
			...DEFAULT_EXTENSION_SETTINGS,
			compactRequestTimeoutMs: 5,
		},
	});

	expect(result.ok).toBe(false);
	if (result.ok) return;
	expect(result.reason).toBe("timeout");
});

test("compact request timeout supports environment overrides", () => {
	const key = "PI_OPENAI_NATIVE_COMPACTION_COMPACT_REQUEST_TIMEOUT_MS";
	const previous = process.env[key];
	try {
		process.env[key] = "4321";
		expect(loadExtensionSettings().settings.compactRequestTimeoutMs).toBe(4321);
	} finally {
		if (previous === undefined) delete process.env[key];
		else process.env[key] = previous;
	}
});

test("debug artifacts use private directory and file permissions", () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-native-compact-artifacts-"));
	try {
		const artifactRoot = path.join(tempRoot, "artifacts");
		const artifactPath = writeDebugArtifact(
			"lifecycle",
			{ event: "permissions-test" },
			{
				...DEFAULT_EXTENSION_SETTINGS,
				debug: true,
				artifactRoot,
			},
			{ cwd: tempRoot, sessionId: "session-test" },
		);

		expect(artifactPath).toBeDefined();
		expect(fs.statSync(artifactRoot).mode & 0o777).toBe(0o700);
		expect(fs.statSync(path.dirname(artifactPath!)).mode & 0o777).toBe(0o700);
		expect(fs.statSync(artifactPath!).mode & 0o777).toBe(0o600);
	} finally {
		fs.rmSync(tempRoot, { recursive: true, force: true });
	}
});

test("debug artifact failures do not escape into compaction hooks", () => {
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-native-compact-artifact-failure-"));
	try {
		const artifactRoot = path.join(tempRoot, "not-a-directory");
		fs.writeFileSync(artifactRoot, "occupied");
		expect(
			writeDebugArtifact(
				"lifecycle",
				{ event: "failure-test" },
				{
					...DEFAULT_EXTENSION_SETTINGS,
					debug: true,
					artifactRoot,
				},
				{ cwd: tempRoot, sessionId: "session-test" },
			),
		).toBeUndefined();
	} finally {
		fs.rmSync(tempRoot, { recursive: true, force: true });
	}
});

test("compaction window drops transient goal continuation and UI custom messages", async () => {
	const { collectCompactionWindowMessages } = await loadSerializerModule();
	const messages = collectCompactionWindowMessages({
		messagesToSummarize: [
			{ role: "user", content: [{ type: "text", text: "keep me" }], timestamp: 1 },
			{ role: "custom", customType: "goal-continuation", content: "drop me", display: false, timestamp: 2 },
		],
		turnPrefixMessages: [
			{ role: "custom", customType: "goal-ui", content: "drop me too", display: true, timestamp: 3 },
			{ role: "custom", customType: "other-extension", content: "keep custom", display: false, timestamp: 4 },
		],
	} as never);

	expect(messages.map((message) => (message as { role?: string; customType?: string }).customType ?? message.role)).toEqual([
		"user",
		"other-extension",
	]);
});

test("native replay live tail drops transient goal continuation and UI custom entries", async () => {
	const { collectLiveTailMessages } = await loadPayloadRewriteModule();
	const messages = collectLiveTailMessages([
		{ type: "message", id: "user-1", timestamp: "2026-01-01T00:00:00.000Z", message: { role: "user", content: "keep" } },
		{
			type: "custom_message",
			id: "goal-1",
			timestamp: "2026-01-01T00:00:01.000Z",
			customType: "goal-continuation",
			content: "drop",
			display: false,
		},
		{
			type: "custom_message",
			id: "goal-ui-1",
			timestamp: "2026-01-01T00:00:02.000Z",
			customType: "goal-ui",
			content: "drop",
			display: true,
		},
		{
			type: "custom_message",
			id: "other-1",
			timestamp: "2026-01-01T00:00:03.000Z",
			customType: "other-extension",
			content: "keep",
			display: false,
		},
	] as never);

	expect(messages.map((message) => (message as { role?: string; customType?: string }).customType ?? message.role)).toEqual([
		"user",
		"other-extension",
	]);
});

test("serializer gives multiple unsigned assistant text blocks unique fallback ids", async () => {
	const { serializeMessagesToResponsesInput } = await loadSerializerModule();
	const input = serializeMessagesToResponsesInput(baseModel as never, [
		{
			role: "assistant",
			provider: baseModel.provider,
			api: baseModel.api,
			model: baseModel.id,
			stopReason: "stop",
			content: [
				{ type: "text", text: "one" },
				{ type: "text", text: "two" },
			],
			timestamp: 2,
		},
	] as never);

	expect(input.map((item) => (item as { id?: string }).id)).toEqual(["msg_0_0", "msg_0_1"]);
});

test("serializer preserves native image generation output items", async () => {
	const { serializeMessagesToResponsesInput } = await loadSerializerModule();
	const imageCall = {
		type: "image_generation_call",
		item: { type: "image_generation_call", id: "ig_1", status: "completed", result: null },
	};
	const input = serializeMessagesToResponsesInput(baseModel as never, [
		{
			role: "assistant",
			provider: baseModel.provider,
			api: baseModel.api,
			model: baseModel.id,
			stopReason: "stop",
			content: [imageCall],
			timestamp: 2,
		},
	] as never);

	expect(input).toEqual([imageCall.item]);
});

test("serializer sanitizes unpaired surrogates in instructions and message content", async () => {
	const { serializeMessagesToCompactRequest, serializeMessagesToResponsesInput } = await loadSerializerModule();
	const invalid = "\ud800Hello\udc00";
	const request = serializeMessagesToCompactRequest({
		model: baseModel as never,
		instructions: `Prefix ${invalid}`,
		messages: [
			{ role: "user", content: [{ type: "text", text: invalid }], timestamp: 1 },
			{
				role: "assistant",
				provider: baseModel.provider,
				api: baseModel.api,
				model: baseModel.id,
				stopReason: "stop",
				content: [{ type: "text", text: invalid, textSignature: JSON.stringify({ v: 1, id: "msg_1" }) }],
				timestamp: 2,
			},
			{
				role: "toolResult",
				toolCallId: "call_1|fc_call_1",
				toolName: "read",
				isError: false,
				content: [{ type: "text", text: invalid }],
				timestamp: 3,
			},
		],
	});

	expect(JSON.stringify(request.instructions)).not.toContain("\\ud800");
	expect(JSON.stringify(request.input)).not.toContain("\\ud800");
	expect(JSON.stringify(request.input)).not.toContain("\\udc00");

	const inputOnly = serializeMessagesToResponsesInput(baseModel as never, [
		{ role: "user", content: [{ type: "text", text: invalid }], timestamp: 1 },
	] as never);
	expect(JSON.stringify(inputOnly)).not.toContain("\\ud800");
	expect(JSON.stringify(inputOnly)).not.toContain("\\udc00");
});
