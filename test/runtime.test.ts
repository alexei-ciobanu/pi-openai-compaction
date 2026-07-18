import { describe, expect, test } from "bun:test";
import { resolveNativeCompactionEnvironment } from "../src/runtime";
import { registerNativeCompactionTransport } from "../src/transport";

describe("resolveNativeCompactionEnvironment", () => {
	test("uses getApiKeyAndHeaders to resolve request auth", async () => {
		const resolution = await resolveNativeCompactionEnvironment({
			model: {
				provider: "openai",
				api: "openai-responses",
				id: "gpt-5.4",
				baseUrl: "https://example.com/v1",
			},
			modelRegistry: {
				async getApiKeyAndHeaders(model: { provider: string; id: string }) {
					if (model.provider !== "openai" || model.id !== "gpt-5.4") {
						return { ok: false, error: "unexpected model" };
					}
					return {
						ok: true,
						apiKey: "sk-openai",
						headers: {
							"x-test-request-header": "present",
						},
					};
				},
			},
		} as any);

		expect(resolution).toEqual({
			ok: true,
			runtime: expect.objectContaining({
				provider: "openai",
				api: "openai-responses",
				model: "gpt-5.4",
				baseUrl: "https://example.com/v1",
				apiKey: "sk-openai",
				headers: {
					"x-test-request-header": "present",
				},
				compactPath: "responses/compact",
				compactUrl: "https://example.com/v1/responses/compact",
				replayPolicy: "canonical-window",
			}),
		});
	});

	test("uses Codex fresh-context replay for the Codex API family", async () => {
		const resolution = await resolveNativeCompactionEnvironment({
			model: {
				provider: "openai-codex",
				api: "openai-codex-responses",
				id: "gpt-5.6-luna",
				baseUrl: "https://chatgpt.com/backend-api",
			},
			modelRegistry: {
				async getApiKeyAndHeaders() {
					return { ok: true, apiKey: "codex-oauth-token" };
				},
			},
		} as any);

		expect(resolution).toEqual({
			ok: true,
			runtime: expect.objectContaining({ replayPolicy: "codex-fresh-context" }),
		});
	});

	test("returns missing-api-key when request auth resolves without an api key", async () => {
		const resolution = await resolveNativeCompactionEnvironment({
			model: {
				provider: "openai",
				api: "openai-responses",
				id: "gpt-5.4",
				baseUrl: "https://example.com/v1",
			},
			modelRegistry: {
				async getApiKeyAndHeaders() {
					return {
						ok: true,
						apiKey: undefined,
						headers: {
							"x-test-request-header": "present",
						},
					};
				},
			},
		} as any);

		expect(resolution).toEqual({
			ok: false,
			reason: "missing-api-key",
			provider: "openai",
			api: "openai-responses",
			model: "gpt-5.4",
			baseUrl: "https://example.com/v1",
		});
	});

	test("honors configured supportedProviders for OpenAI-compatible proxies", async () => {
		const resolution = await resolveNativeCompactionEnvironment(
			{
				model: {
					provider: "custom-litellm",
					api: "openai-responses",
					id: "gpt-5.4",
					baseUrl: "https://proxy.example.com/v1",
				},
				modelRegistry: {
					async getApiKeyAndHeaders(model: { provider: string; id: string }) {
						if (model.provider !== "custom-litellm" || model.id !== "gpt-5.4") {
							return { ok: false, error: "unexpected model" };
						}
						return {
							ok: true,
							apiKey: "sk-custom-litellm",
							headers: {
								"x-proxy-header": "proxy-value",
							},
						};
					},
				},
			} as any,
			{
				supportedProviders: ["custom-litellm"],
				supportedApis: ["openai-responses"],
			},
		);

		expect(resolution).toEqual({
			ok: true,
			runtime: expect.objectContaining({
				provider: "custom-litellm",
				api: "openai-responses",
				model: "gpt-5.4",
				baseUrl: "https://proxy.example.com/v1",
				apiKey: "sk-custom-litellm",
				headers: {
					"x-proxy-header": "proxy-value",
				},
				compactPath: "responses/compact",
				compactUrl: "https://proxy.example.com/v1/responses/compact",
			}),
		});
	});

	test("accepts a custom E2EE provider through an explicitly registered compact transport", async () => {
		const adapter = {
			id: "test-e2ee-transport",
			provider: "pi-relay-e2ee",
			resolveModel: (model: string) =>
				model === "openai-codex/gpt-5.6-luna"
					? { apiFamily: "openai-codex-responses" as const, replayPolicy: "codex-fresh-context" as const }
					: undefined,
			executeCompact: async () => ({ status: 200, bodyText: "{}" }),
		};
		const unregister = registerNativeCompactionTransport(adapter);
		try {
			const resolution = await resolveNativeCompactionEnvironment({
				model: {
					provider: "pi-relay-e2ee",
					api: "pi-model-relay-e2ee-v2",
					id: "openai-codex/gpt-5.6-luna",
					baseUrl: "http://127.0.0.1:8787",
				},
				modelRegistry: {
					async getApiKeyAndHeaders() {
						return { ok: true, apiKey: undefined, headers: undefined };
					},
				},
			} as any);

			expect(resolution).toEqual({
				ok: true,
				runtime: expect.objectContaining({
					provider: "pi-relay-e2ee",
					api: "openai-codex-responses",
					model: "openai-codex/gpt-5.6-luna",
					baseUrl: "http://127.0.0.1:8787",
				replayPolicy: "codex-fresh-context",
					compactTransport: adapter,
				}),
			});
		} finally {
			unregister();
		}
	});

	test("enables xAI Grok 4.5 with compaction-head replay", async () => {
		const resolution = await resolveNativeCompactionEnvironment({
			model: {
				provider: "xai",
				api: "openai-responses",
				id: "grok-4.5",
				baseUrl: "https://api.x.ai/v1",
			},
			modelRegistry: {
				async getApiKeyAndHeaders() {
					return { ok: true, apiKey: "xai-oauth-token" };
				},
			},
		} as any);

		expect(resolution).toEqual({
			ok: true,
			runtime: expect.objectContaining({
				provider: "xai",
				api: "openai-responses",
				model: "grok-4.5",
				compactUrl: "https://api.x.ai/v1/responses/compact",
				replayPolicy: "xai-compaction-head",
			}),
		});
	});
});
