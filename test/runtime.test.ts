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
			}),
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
			provider: "codex-relay-e2ee",
			apiFamily: "openai-codex-responses" as const,
			executeCompact: async () => ({ status: 200, bodyText: "{}" }),
		};
		const unregister = registerNativeCompactionTransport(adapter);
		try {
			const resolution = await resolveNativeCompactionEnvironment({
				model: {
					provider: "codex-relay-e2ee",
					api: "codex-relay-e2ee-v1",
					id: "gpt-5.6-luna",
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
					provider: "codex-relay-e2ee",
					api: "openai-codex-responses",
					model: "gpt-5.6-luna",
					baseUrl: "http://127.0.0.1:8787",
					compactTransport: adapter,
				}),
			});
		} finally {
			unregister();
		}
	});
});
