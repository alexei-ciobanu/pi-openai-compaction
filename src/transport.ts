import type {
	NativeCompactionRequestBody,
	ResponsesInputItem,
} from "./serializer.ts";

export const NATIVE_COMPACTION_TRANSPORT_REGISTRY = Symbol.for(
	"alexei-ciobanu.pi-openai-compaction.transport-registry.v1",
);

export type NativeCompactionTransportApiFamily =
	| "openai-responses"
	| "openai-codex-responses";

/**
 * Provider replay contracts are documented in docs/provider-compaction-contracts.md.
 * Keep these names explicit: upstream providers do not share one prompt-refresh
 * contract even though they expose similarly shaped compact endpoints.
 */
export type NativeCompactionReplayPolicy =
	| "canonical-window"
	| "xai-compaction-head"
	| "codex-fresh-context";

export type NativeCompactionTransportModelSupport = {
	apiFamily: NativeCompactionTransportApiFamily;
	replayPolicy: NativeCompactionReplayPolicy;
};

export type NativeCompactionTransportHttpResponse = {
	status: number;
	headers?: Record<string, string>;
	bodyText: string;
};

export type NativeCompactionTransportReplayPlan =
	| {
			version: 2;
			mode: "replace";
			model: string;
			compactedWindow: ResponsesInputItem[];
			liveTail: ResponsesInputItem[];
	  }
	| {
			version: 2;
			mode: "inject";
			model: string;
			compactedWindow: ResponsesInputItem[];
	  };

export type NativeCompactionTransportAdapter = {
	id: string;
	provider: string;
	resolveModel(model: string): NativeCompactionTransportModelSupport | undefined;
	executeCompact(args: {
		model: string;
		request: NativeCompactionRequestBody;
		signal: AbortSignal;
		sessionId?: string;
		clientRequestId?: string;
	}): Promise<NativeCompactionTransportHttpResponse>;
	setReplayPlan?(
		sessionId: string,
		plan: NativeCompactionTransportReplayPlan | undefined,
	): void;
};

type NativeCompactionTransportRegistry = {
	adapters: Map<string, NativeCompactionTransportAdapter>;
};

function getRegistry(): NativeCompactionTransportRegistry {
	const globals = globalThis as typeof globalThis & Record<symbol, unknown>;
	let registry = globals[NATIVE_COMPACTION_TRANSPORT_REGISTRY] as
		| NativeCompactionTransportRegistry
		| undefined;
	if (!registry) {
		registry = { adapters: new Map() };
		globals[NATIVE_COMPACTION_TRANSPORT_REGISTRY] = registry;
	}
	return registry;
}

export function registerNativeCompactionTransport(
	adapter: NativeCompactionTransportAdapter,
): () => void {
	getRegistry().adapters.set(adapter.provider, adapter);
	return () => {
		const registry = getRegistry();
		if (registry.adapters.get(adapter.provider) === adapter) {
			registry.adapters.delete(adapter.provider);
		}
	};
}

export function getNativeCompactionTransport(
	provider: string,
): NativeCompactionTransportAdapter | undefined {
	return getRegistry().adapters.get(provider);
}
