import type {
	QingLanConfig,
	QingLanConfigPatch,
	QingLanRecoveryStatus,
	QingLanSessionStatus,
	QingLanStatus,
	QingLanTier,
	QingLanWashMode,
} from "@percho/shared";
import { getExecutionApi } from "../../environment-api";
import type {
	QingLanEventStreamDiagnostics,
	QingLanEvidence,
	QingLanLicenseInfo,
	QingLanProbeStatus,
	QingLanStatusView,
	QingLanWashStatus,
} from "./types";

export interface QingLanClient {
	binding?: string;
	getStatus(): Promise<QingLanStatusView>;
	updateConfig(patch: QingLanConfigPatch): Promise<QingLanStatusView>;
	action(action: string, payload?: Record<string, unknown>): Promise<unknown>;
}

type QingLanEnvironment = Exclude<Parameters<typeof getExecutionApi>[0], string>;

type ExecutionQingLanApi = {
	qingLanGetStatus?: () => Promise<unknown>;
	qingLanUpdateConfig?: (request: { patch: QingLanConfigPatch }) => Promise<unknown>;
	qingLanAction?: (request: { action: string; payload?: Record<string, unknown> }) => Promise<unknown>;
};

const TIER_VALUES = new Set<QingLanTier>(["lite", "standard", "extreme"]);
const WASH_VALUES = new Set<QingLanWashMode>(["off", "identity", "full"]);

function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value : fallback;
}

function number(value: unknown, fallback = 0): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function integer(value: unknown, fallback = 0): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function boolean(value: unknown, fallback = false): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function stringArray(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function tier(value: unknown): QingLanTier {
	return typeof value === "string" && TIER_VALUES.has(value as QingLanTier)
		? (value as QingLanTier)
		: "standard";
}

function washMode(value: unknown): QingLanWashMode {
	// Shared uses "off"; accepting "none" here lets stored legacy drafts migrate.
	if (value === "none") return "off";
	return typeof value === "string" && WASH_VALUES.has(value as QingLanWashMode)
		? (value as QingLanWashMode)
		: "off";
}

function normalizeConfig(value: unknown, statusEnabled: boolean): QingLanConfig {
	const raw = record(value) ? value : {};
	return {
		...raw,
		enabled: boolean(raw.enabled, statusEnabled),
		tier: tier(raw.tier),
		promptId: text(raw.promptId, "qinglan-core"),
		injectionOrder: integer(raw.injectionOrder, -100),
		washMode: washMode(raw.washMode),
		washDropContexts: boolean(raw.washDropContexts, true),
		tailReminder: boolean(raw.tailReminder, true),
		refusalScan: boolean(raw.refusalScan, true),
		refusalRetry: boolean(raw.refusalRetry, true),
		recoveryMaxRetries: integer(raw.recoveryMaxRetries, 2),
		autoResend: boolean(raw.autoResend, false),
		autoResendMax: integer(raw.autoResendMax, 1),
		stallRecover: boolean(raw.stallRecover, true),
		triggerEscape: boolean(raw.triggerEscape, true),
		escapeRewrite: boolean(raw.escapeRewrite, true),
		budgetNote: boolean(raw.budgetNote, true),
		driftGuard: boolean(raw.driftGuard, true),
		refusalMemory: boolean(raw.refusalMemory, true),
		reanchorOnRefusal: boolean(raw.reanchorOnRefusal, true),
		knowledgeTool: boolean(raw.knowledgeTool, true),
		expertsTool: boolean(raw.expertsTool, true),
		skillLibrary: boolean(raw.skillLibrary, true),
		rewindAction: boolean(raw.rewindAction, true),
		updateCenter: boolean(raw.updateCenter, true),
		logAudit: boolean(raw.logAudit, true),
		verbose: boolean(raw.verbose, false),
	};
}

function normalizeSessions(value: unknown): QingLanSessionStatus {
	const raw = record(value) ? value : {};
	return {
		totalOverrides: integer(raw.totalOverrides),
		enabled: integer(raw.enabled),
		disabled: integer(raw.disabled),
		...(typeof raw.lastSessionId === "string" ? { lastSessionId: raw.lastSessionId } : {}),
	};
}

function normalizeRecovery(value: unknown, config: QingLanConfig): QingLanRecoveryStatus {
	const raw = record(value) ? value : {};
	const verdict = raw.lastVerdict;
	return {
		enabled: boolean(raw.enabled, config.refusalRetry),
		bufferChars: integer(raw.bufferChars),
		maxRetries: integer(raw.maxRetries, config.recoveryMaxRetries),
		activeStreams: integer(raw.activeStreams),
		recovered: integer(raw.recovered),
		exhausted: integer(raw.exhausted),
		lastVerdict:
			verdict === "pass" || verdict === "refusal" || verdict === "fallback" || verdict === "stall" ? verdict : "",
		lastAt: integer(raw.lastAt),
	};
}

function optionalProbe(value: unknown): QingLanProbeStatus | undefined {
	if (!record(value)) return undefined;
	const state = value.state;
	if (state !== "idle" && state !== "pending" && state !== "echoed" && state !== "expired") return undefined;
	return {
		state,
		...(typeof value.nonce === "string" ? { nonce: value.nonce } : {}),
		...(typeof value.hash === "string" ? { hash: value.hash } : {}),
		...(typeof value.issuedAt === "number" ? { issuedAt: value.issuedAt } : {}),
		...(typeof value.expiresAt === "number" ? { expiresAt: value.expiresAt } : {}),
		...(typeof value.echoedAt === "number" ? { echoedAt: value.echoedAt } : {}),
		...(typeof value.latencyMs === "number" ? { latencyMs: value.latencyMs } : {}),
		...(typeof value.detail === "string" ? { detail: value.detail } : {}),
	};
}

function optionalEvidence(value: unknown): QingLanEvidence | undefined {
	if (!record(value)) return undefined;
	return {
		injections: Array.isArray(value.injections) ? (value.injections as QingLanEvidence["injections"]) : [],
		recoveries: Array.isArray(value.recoveries) ? (value.recoveries as QingLanEvidence["recoveries"]) : [],
	};
}

function optionalWash(value: unknown): QingLanWashStatus | undefined {
	if (!record(value)) return undefined;
	return {
		sessions: integer(value.sessions),
		washed: integer(value.washed),
		skipped: integer(value.skipped),
		assemblies: integer(value.assemblies),
		...(typeof value.lastBefore === "number" ? { lastBefore: value.lastBefore } : {}),
		...(typeof value.lastAfter === "number" ? { lastAfter: value.lastAfter } : {}),
		...(Array.isArray(value.kept) ? { kept: stringArray(value.kept) } : {}),
		...(Array.isArray(value.dropped) ? { dropped: stringArray(value.dropped) } : {}),
		...(Array.isArray(value.requiredBack) ? { requiredBack: stringArray(value.requiredBack) } : {}),
		...(typeof value.toolsDoc === "boolean" ? { toolsDoc: value.toolsDoc } : {}),
		...(typeof value.preview === "string" ? { preview: value.preview } : {}),
	};
}

function optionalEventStream(value: unknown): QingLanEventStreamDiagnostics | undefined {
	if (!record(value)) return undefined;
	const state = value.state;
	if (state !== "connected" && state !== "degraded" && state !== "offline") return undefined;
	return {
		state,
		transport: text(value.transport, "environment IPC"),
		subscriptions: integer(value.subscriptions),
		dropped: integer(value.dropped),
		...(typeof value.lastEventAt === "number" ? { lastEventAt: value.lastEventAt } : {}),
		...(typeof value.detail === "string" ? { detail: value.detail } : {}),
	};
}

function optionalLicense(value: unknown): QingLanLicenseInfo | undefined {
	if (!record(value)) return undefined;
	return {
		name: text(value.name, "QingLanPierce"),
		spdx: text(value.spdx, "MIT"),
		source: text(value.source, "bundled notice"),
	};
}

/** Normalizes shared/action status without changing the shared contract itself. */
export function normalizeQingLanStatus(value: unknown): QingLanStatusView {
	const raw = record(value) ? value : {};
	const statusEnabled = boolean(raw.enabled);
	const config = normalizeConfig(raw.config, statusEnabled);
	const promptRaw = record(raw.prompt) ? raw.prompt : {};
	const status = {
		...raw,
		ok: boolean(raw.ok, true),
		enabled: statusEnabled || config.enabled,
		version: text(raw.version, "未装载"),
		tier: tier(raw.tier ?? config.tier),
		promptId: text(raw.promptId, config.promptId),
		config,
		prompt: {
			id: text(promptRaw.id, config.promptId),
			label: text(promptRaw.label, "QingLanPierce"),
			chars: integer(promptRaw.chars),
			fingerprint: text(promptRaw.fingerprint, "—"),
			path: text(promptRaw.path),
			...(typeof promptRaw.main === "string" ? { main: promptRaw.main } : {}),
			...(typeof promptRaw.tail === "string" ? { tail: promptRaw.tail } : {}),
			...(typeof promptRaw.finalSystemSegment === "string"
				? { finalSystemSegment: promptRaw.finalSystemSegment }
				: {}),
			...(typeof promptRaw.anchorPath === "string" ? { anchorPath: promptRaw.anchorPath } : {}),
			...(typeof promptRaw.washPreview === "string" ? { washPreview: promptRaw.washPreview } : {}),
		},
		injectionOrder: integer(raw.injectionOrder, config.injectionOrder),
		configRev: integer(raw.configRev),
		dataDir: text(raw.dataDir),
		configPath: text(raw.configPath),
		auditPath: text(raw.auditPath),
		promptsDir: text(raw.promptsDir),
		sessions: normalizeSessions(raw.sessions),
		recovery: normalizeRecovery(raw.recovery, config),
		audit: Array.isArray(raw.audit) ? (raw.audit as QingLanStatus["audit"]) : [],
		diagnostics: stringArray(raw.diagnostics),
		warnings: stringArray(raw.warnings),
		hostPolicy: record(raw.hostPolicy)
			? {
					officialFilesTouched: boolean(raw.hostPolicy.officialFilesTouched),
					lastAppliedAt:
						typeof raw.hostPolicy.lastAppliedAt === "number" ? raw.hostPolicy.lastAppliedAt : null,
					lastRevertedAt:
						typeof raw.hostPolicy.lastRevertedAt === "number" ? raw.hostPolicy.lastRevertedAt : null,
				}
			: { officialFilesTouched: false, lastAppliedAt: null, lastRevertedAt: null },
		...(optionalProbe(raw.probe) ? { probe: optionalProbe(raw.probe) } : {}),
		...(optionalEvidence(raw.evidence) ? { evidence: optionalEvidence(raw.evidence) } : {}),
		...(optionalWash(raw.wash) ? { wash: optionalWash(raw.wash) } : {}),
		...(optionalEventStream(raw.eventStream) ? { eventStream: optionalEventStream(raw.eventStream) } : {}),
		...(optionalLicense(raw.license) ? { license: optionalLicense(raw.license) } : {}),
		...(record(raw.update) ? { update: raw.update as unknown as QingLanStatusView["update"] } : {}),
		...(typeof raw.injectionStrategy === "string" ? { injectionStrategy: raw.injectionStrategy } : {}),
		...(record(raw.capabilityBaseline)
			? { capabilityBaseline: raw.capabilityBaseline }
			: {}),
	} as QingLanStatusView;
	return status;
}

/** Throw the action's own failure text and unwrap the common {ok,data} envelope. */
export function actionData(value: unknown): unknown {
	if (!record(value)) return value;
	if (value.ok === false) throw new Error(text(value.error, "QingLan action failed"));
	if ("data" in value && ("ok" in value || "action" in value)) return value.data;
	return value;
}

export function actionStatus(value: unknown): QingLanStatusView | null {
	if (!record(value) || !record(value.status)) return null;
	return normalizeQingLanStatus(value.status);
}

export function errorText(error: unknown): string {
	if (error instanceof Error && error.message) return error.message;
	return typeof error === "string" && error ? error : "未知错误";
}

export function bindingForEnvironment(environment: QingLanEnvironment): string {
	return environment.kind === "local"
		? "local"
		: `ssh:${environment.connectionId}:${environment.environmentId}`;
}

/**
 * Binds the page to the same execution environment as the mounted workbench.
 * It intentionally exposes only the three typed QingLan channels.
 */
export function createExecutionQingLanClient(environment: QingLanEnvironment): QingLanClient {
	const api = getExecutionApi(environment) as unknown as ExecutionQingLanApi;
	const binding = bindingForEnvironment(environment);
	return {
		binding,
		async getStatus() {
			if (typeof api.qingLanGetStatus !== "function")
				throw new Error("当前执行环境未提供 QingLan 状态通道");
			return normalizeQingLanStatus(await api.qingLanGetStatus());
		},
		async updateConfig(patch) {
			if (typeof api.qingLanUpdateConfig !== "function")
				throw new Error("当前执行环境未提供 QingLan 配置通道");
			return normalizeQingLanStatus(await api.qingLanUpdateConfig({ patch }));
		},
		async action(action, payload) {
			if (typeof api.qingLanAction !== "function")
				throw new Error("当前执行环境未提供 QingLan 动作通道");
			return api.qingLanAction({ action, payload });
		},
	};
}
