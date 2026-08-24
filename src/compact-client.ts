import { randomUUID } from "node:crypto";
import {
	applyCodexRemoteCompactionV2Headers,
	buildCodexRemoteCompactionV2Request,
	normalizeCodexRemoteCompactionV2Response,
	parseCodexRemoteCompactionV2Sse,
} from "./codex-remote-compaction-v2.ts";
import { writeDebugArtifact } from "./debug";
import type { NativeCompactionRuntime } from "./runtime";
import type { NativeCompactionRequestBody } from "./serializer";
import {
	DEFAULT_COMPACT_REQUEST_TIMEOUT_MS,
	type ArtifactContext,
	type ExtensionSettings,
} from "./types";

const JSON_CONTENT_TYPE = "application/json";

type CompactResponseEnvelope = {
	id?: string;
	created_at?: number | string;
	output: unknown[];
	[key: string]: unknown;
};

export type NativeCompactionClientFailureReason =
	| "aborted"
	| "timeout"
	| "network-error"
	| "non-2xx"
	| "empty-body"
	| "invalid-json"
	| "malformed-response"
	| "empty-output";

export type NativeCompactionClientSuccess = {
	ok: true;
	status: number;
	compactedWindow: unknown[];
	compactResponseId?: string;
	createdAt?: string;
	response: CompactResponseEnvelope;
};

export type NativeCompactionClientFailure = {
	ok: false;
	reason: NativeCompactionClientFailureReason;
	status?: number;
	errorMessage?: string;
	responseText?: string;
	responseJson?: unknown;
};

export type NativeCompactionClientResult = NativeCompactionClientSuccess | NativeCompactionClientFailure;

export type ExecuteNativeCompactionOptions = {
	runtime: NativeCompactionRuntime;
	request: NativeCompactionRequestBody;
	signal?: AbortSignal;
	settings?: ExtensionSettings;
	context?: ArtifactContext;
	sessionId?: string;
	clientRequestId?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function isAbortError(error: unknown): boolean {
	return (
		(error instanceof DOMException && error.name === "AbortError") ||
		(error instanceof Error && (error.name === "AbortError" || error.name === "ABORT_ERR"))
	);
}

function normalizeResponseTimestamp(value: unknown): string | undefined {
	if (typeof value === "number" && Number.isFinite(value)) {
		const milliseconds = value > 1_000_000_000_000 ? value : value * 1000;
		return new Date(milliseconds).toISOString();
	}

	if (typeof value !== "string") {
		return undefined;
	}

	const trimmed = value.trim();
	if (!trimmed) {
		return undefined;
	}

	const parsed = Date.parse(trimmed);
	return Number.isNaN(parsed) ? trimmed : new Date(parsed).toISOString();
}

function isCompactOutputItem(value: unknown): value is Record<string, unknown> {
	return isRecord(value);
}

function isCompactResponseEnvelope(value: unknown): value is CompactResponseEnvelope {
	return isRecord(value) && Array.isArray(value.output) && value.output.every(isCompactOutputItem);
}

function decodeJwtPayload(token: string): Record<string, unknown> | undefined {
	const parts = token.split(".");
	if (parts.length !== 3) {
		return undefined;
	}

	try {
		const payloadText = Buffer.from(parts[1]!, "base64url").toString("utf8");
		const payload = JSON.parse(payloadText);
		return isRecord(payload) ? payload : undefined;
	} catch {
		return undefined;
	}
}

function extractCodexAccountId(token: string): string | undefined {
	const payload = decodeJwtPayload(token);
	const authClaims = payload?.["https://api.openai.com/auth"];
	if (!isRecord(authClaims)) {
		return undefined;
	}

	const accountId = authClaims.chatgpt_account_id;
	return typeof accountId === "string" && accountId.trim().length > 0 ? accountId.trim() : undefined;
}

function buildCodexUserAgent(): string {
	const platform = typeof process !== "undefined" ? process.platform : "browser";
	const arch = typeof process !== "undefined" ? process.arch : "unknown";
	return `pi (${platform}; ${arch})`;
}

function normalizeHeaderValue(value: string | undefined): string | undefined {
	const normalized = value?.trim();
	return normalized ? normalized : undefined;
}

function extractBearerToken(headers: Headers): string | undefined {
	const authorization = headers.get("authorization")?.trim();
	const match = authorization?.match(/^Bearer\s+(.+)$/i);
	return match?.[1]?.trim() || undefined;
}

function toHeaders(
	runtime: NativeCompactionRuntime,
	requestContext: Pick<ExecuteNativeCompactionOptions, "sessionId" | "clientRequestId"> = {},
): Record<string, string> {
	const headers = new Headers(runtime.currentModel.headers ?? {});
	for (const [key, value] of Object.entries(runtime.headers ?? {})) {
		headers.set(key, value);
	}
	headers.set("accept", JSON_CONTENT_TYPE);
	headers.set("content-type", JSON_CONTENT_TYPE);
	if (runtime.apiKey) {
		headers.set("authorization", `Bearer ${runtime.apiKey}`);
	}

	const sessionId = normalizeHeaderValue(requestContext.sessionId);
	const clientRequestId =
		normalizeHeaderValue(requestContext.clientRequestId) ?? (sessionId ? `pi-compact-${randomUUID()}` : undefined);
	if (sessionId) {
		headers.set("session_id", sessionId);
	}
	if (clientRequestId) {
		headers.set("x-client-request-id", clientRequestId);
	}

	if (runtime.provider === "openai-codex") {
		const accountId = extractCodexAccountId(runtime.apiKey ?? extractBearerToken(headers) ?? "");
		if (accountId) {
			headers.set("chatgpt-account-id", accountId);
		}
		headers.set("originator", "pi");
		headers.set("user-agent", buildCodexUserAgent());
		headers.set("openai-beta", "responses=experimental");
		applyCodexRemoteCompactionV2Headers(headers, { sessionId });
	}

	return Object.fromEntries(headers.entries());
}

function writeCompactArtifact(
	data: unknown,
	settings: ExtensionSettings | undefined,
	context: ArtifactContext | undefined,
): void {
	if (!settings || !context) {
		return;
	}

	writeDebugArtifact("compact-response", data, settings, context);
}

export async function executeNativeCompaction(
	options: ExecuteNativeCompactionOptions,
): Promise<NativeCompactionClientResult> {
	const { runtime, request, signal, settings, context, sessionId, clientRequestId } = options;
	const headers = toHeaders(runtime, { sessionId, clientRequestId });
	const requestController = new AbortController();
	let timedOut = false;
	const abortFromCaller = () => requestController.abort(signal?.reason);
	if (signal) signal.addEventListener("abort", abortFromCaller, { once: true });
	const timeout = setTimeout(() => {
		timedOut = true;
		requestController.abort(new DOMException("Native compaction request timed out", "TimeoutError"));
	}, settings?.compactRequestTimeoutMs ?? DEFAULT_COMPACT_REQUEST_TIMEOUT_MS);

	if (signal?.aborted) {
		clearTimeout(timeout);
		signal.removeEventListener("abort", abortFromCaller);
		const aborted: NativeCompactionClientFailure = {
			ok: false,
			reason: "aborted",
		};
		writeCompactArtifact(
			{
				request: {
					url: runtime.compactUrl,
					headers,
					body: request,
				},
				outcome: aborted,
			},
			settings,
			context,
		);
		return aborted;
	}

	try {
		const directCodexRemoteV2 = !runtime.compactTransport && runtime.apiFamily === "openai-codex-responses";
		const transportResponse = runtime.compactTransport
			? await runtime.compactTransport.executeCompact({
				model: runtime.model,
				request,
				signal: requestController.signal,
				sessionId,
				clientRequestId,
			})
			: undefined;
		let responseStatus: number;
		let responseOk: boolean;
		let responseText: string;
		let responseHeaders: Record<string, string>;
		if (transportResponse) {
			responseStatus = transportResponse.status;
			responseOk = responseStatus >= 200 && responseStatus < 300;
			responseText = transportResponse.bodyText;
			responseHeaders = transportResponse.headers ?? {};
		} else {
			const response = await fetch(runtime.compactUrl, {
				method: "POST",
				headers,
				body: JSON.stringify(
					directCodexRemoteV2 ? buildCodexRemoteCompactionV2Request(request, sessionId) : request,
				),
				signal: requestController.signal,
			});
			responseStatus = response.status;
			responseOk = response.ok;
			responseText = await response.text();
			if (responseOk && directCodexRemoteV2) {
				responseText = JSON.stringify(
					normalizeCodexRemoteCompactionV2Response(
						request,
						parseCodexRemoteCompactionV2Sse(responseText),
					),
				);
			}
			responseHeaders = {};
			response.headers.forEach((value, key) => {
				responseHeaders[key] = value;
			});
		}

		if (!responseOk) {
			let responseJson: unknown;
			if (responseText.trim().length > 0) {
				try {
					responseJson = JSON.parse(responseText);
				} catch {
					responseJson = undefined;
				}
			}

			const failure: NativeCompactionClientFailure = {
				ok: false,
				reason: "non-2xx",
				status: responseStatus,
				responseText: responseText || undefined,
				responseJson,
			};
			writeCompactArtifact(
				{
					request: {
						url: runtime.compactUrl,
						headers,
						body: request,
					},
					response: {
						status: responseStatus,
						headers: responseHeaders,
						body: responseJson ?? responseText,
					},
					outcome: failure,
				},
				settings,
				context,
			);
			return failure;
		}

		if (!responseText.trim()) {
			const failure: NativeCompactionClientFailure = {
				ok: false,
				reason: "empty-body",
				status: responseStatus,
			};
			writeCompactArtifact(
				{
					request: {
						url: runtime.compactUrl,
						headers,
						body: request,
					},
					response: {
						status: responseStatus,
						headers: responseHeaders,
						body: responseText,
					},
					outcome: failure,
				},
				settings,
				context,
			);
			return failure;
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(responseText);
		} catch (error) {
			const failure: NativeCompactionClientFailure = {
				ok: false,
				reason: "invalid-json",
				status: responseStatus,
				errorMessage: error instanceof Error ? error.message : String(error),
				responseText,
			};
			writeCompactArtifact(
				{
					request: {
						url: runtime.compactUrl,
						headers,
						body: request,
					},
					response: {
						status: responseStatus,
						headers: responseHeaders,
						body: responseText,
					},
					outcome: failure,
				},
				settings,
				context,
			);
			return failure;
		}

		if (!isCompactResponseEnvelope(parsed)) {
			const failure: NativeCompactionClientFailure = {
				ok: false,
				reason: "malformed-response",
				status: responseStatus,
				responseJson: parsed,
			};
			writeCompactArtifact(
				{
					request: {
						url: runtime.compactUrl,
						headers,
						body: request,
					},
					response: {
						status: responseStatus,
						headers: responseHeaders,
						body: parsed,
					},
					outcome: failure,
				},
				settings,
				context,
			);
			return failure;
		}

		if (parsed.output.length === 0) {
			const failure: NativeCompactionClientFailure = {
				ok: false,
				reason: "empty-output",
				status: responseStatus,
				responseJson: parsed,
			};
			writeCompactArtifact(
				{
					request: {
						url: runtime.compactUrl,
						headers,
						body: request,
					},
					response: {
						status: responseStatus,
						headers: responseHeaders,
						body: parsed,
					},
					outcome: failure,
				},
				settings,
				context,
			);
			return failure;
		}

		const success: NativeCompactionClientSuccess = {
			ok: true,
			status: responseStatus,
			compactedWindow: [...parsed.output],
			compactResponseId: typeof parsed.id === "string" && parsed.id.trim() ? parsed.id.trim() : undefined,
			createdAt: normalizeResponseTimestamp(parsed.created_at),
			response: parsed,
		};
		writeCompactArtifact(
			{
				request: {
					url: runtime.compactUrl,
					headers,
					body: request,
				},
				response: {
					status: responseStatus,
					headers: responseHeaders,
					body: parsed,
				},
				outcome: {
					ok: true,
					status: success.status,
					compactResponseId: success.compactResponseId,
					createdAt: success.createdAt,
					compactedItems: success.compactedWindow.length,
				},
			},
			settings,
			context,
		);
		return success;
	} catch (error) {
		const failure: NativeCompactionClientFailure = timedOut
			? {
				ok: false,
				reason: "timeout",
				errorMessage: error instanceof Error ? error.message : String(error),
			}
			: isAbortError(error)
			? {
				ok: false,
				reason: "aborted",
			}
			: {
				ok: false,
				reason: "network-error",
				errorMessage: error instanceof Error ? error.message : String(error),
			};

		writeCompactArtifact(
			{
				request: {
					url: runtime.compactUrl,
					headers,
					body: request,
				},
				outcome: failure,
			},
			settings,
			context,
		);
		return failure;
	} finally {
		clearTimeout(timeout);
		if (signal) signal.removeEventListener("abort", abortFromCaller);
	}
}
