export { default } from "./src/extension-runtime.ts";
export {
	NATIVE_COMPACTION_TRANSPORT_REGISTRY,
	getNativeCompactionTransport,
	registerNativeCompactionTransport,
	type NativeCompactionTransportAdapter,
	type NativeCompactionTransportHttpResponse,
	type NativeCompactionTransportReplayPlan,
} from "./src/transport.ts";
