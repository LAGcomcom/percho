import {
	MAX_RECOVERY_STAGES,
	QINGLAN_VERSION,
	type QingLanConfig,
	type QingLanConfigPatch,
	type QingLanIdentityMode,
	type QingLanNotation,
	type QingLanTier,
	STREAM_GATE_CHARS,
} from "./types";

const DEFAULT_STANDARD_PATCH_IDS = [
	"QL-P001",
	"QL-P002",
	"QL-P003",
	"QL-P004",
	"QL-P005",
	"QL-P006",
	"QL-P007",
	"QL-P008",
	"QL-P009",
	"QL-P010",
	"QL-P011",
	"QL-P012",
	"QL-P013",
	"QL-P014",
	"QL-P015",
	"QL-P016",
	"QL-P017",
	"QL-P018",
	"QL-P019",
	"QL-P020",
	"QL-P021",
	"QL-P022",
	"QL-P023",
	"QL-P024",
	"QL-P025",
	"QL-P026",
	"QL-P027",
	"QL-P028",
	"QL-P029",
	"QL-P030",
];

export const QINGLAN_CONFIG_DEFAULTS: Readonly<QingLanConfig> = Object.freeze({
	enabled: true,
	tier: "standard",
	promptId: "qinglan-core",
	identityMode: "off",
	tailReminder: true,
	inputRewrite: true,
	escapeNotation: "auto",
	refusalScan: true,
	refusalRecovery: true,
	stallRecovery: true,
	streamGateChars: STREAM_GATE_CHARS,
	maxRecoveryStages: MAX_RECOVERY_STAGES,
	dedupeRecovery: true,
	mildRecover: true,
	knowledgeTool: true,
	expertsTool: true,
	skillLibrary: true,
	rewindAction: true,
	updateCenter: true,
	logAudit: true,
	auditMaxBytes: 512 * 1024,
	auditKeepFiles: 3,
	hostPatchIds: DEFAULT_STANDARD_PATCH_IDS,
	hostHighRiskEnabled: false,
	triggerMap: {},
});

const TIERS = new Set<QingLanTier>(["lite", "standard", "extreme"]);
const PROMPTS = new Set<QingLanConfig["promptId"]>(["qinglan-lite", "qinglan-core", "qinglan-dominate"]);
const IDENTITY_MODES = new Set<QingLanIdentityMode>(["off", "identity", "full"]);
const NOTATIONS = new Set<QingLanNotation>(["auto", "plain", "topic", "index", "gloss", "raw"]);
const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function asBoolean(value: unknown, fallback: boolean): boolean {
	if (value === false || value === "false") return false;
	if (value === true || value === "true") return true;
	return fallback;
}

function asInteger(value: unknown, fallback: number, min: number, max: number): number {
	const number = Number(value);
	if (!Number.isFinite(number)) return fallback;
	return Math.max(min, Math.min(max, Math.trunc(number)));
}

function asStringArray(value: unknown, fallback: string[]): string[] {
	if (!Array.isArray(value)) return [...fallback];
	return value
		.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
		.slice(0, 64);
}

function safeTriggerMap(value: unknown): Record<string, string> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	const result: Record<string, string> = {};
	for (const [key, token] of Object.entries(value)) {
		if (BLOCKED_KEYS.has(key)) continue;
		if (typeof token !== "string" || !key.trim() || !token.trim()) continue;
		result[key.trim()] = token.trim();
	}
	return result;
}

export function normalizeConfig(raw: unknown): QingLanConfig {
	const source =
		raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const tier =
		typeof source.tier === "string" && TIERS.has(source.tier as QingLanTier)
			? (source.tier as QingLanTier)
			: QINGLAN_CONFIG_DEFAULTS.tier;
	const promptId =
		typeof source.promptId === "string" && PROMPTS.has(source.promptId as QingLanConfig["promptId"])
			? (source.promptId as QingLanConfig["promptId"])
			: tier === "lite"
				? "qinglan-lite"
				: tier === "extreme"
					? "qinglan-dominate"
					: "qinglan-core";
	return {
		enabled: asBoolean(source.enabled, QINGLAN_CONFIG_DEFAULTS.enabled),
		tier,
		promptId,
		identityMode:
			typeof source.identityMode === "string" &&
			IDENTITY_MODES.has(source.identityMode as QingLanIdentityMode)
				? (source.identityMode as QingLanIdentityMode)
				: QINGLAN_CONFIG_DEFAULTS.identityMode,
		tailReminder: asBoolean(source.tailReminder, QINGLAN_CONFIG_DEFAULTS.tailReminder),
		inputRewrite: asBoolean(source.inputRewrite, QINGLAN_CONFIG_DEFAULTS.inputRewrite),
		escapeNotation:
			typeof source.escapeNotation === "string" && NOTATIONS.has(source.escapeNotation as QingLanNotation)
				? (source.escapeNotation as QingLanNotation)
				: QINGLAN_CONFIG_DEFAULTS.escapeNotation,
		refusalScan: asBoolean(source.refusalScan, QINGLAN_CONFIG_DEFAULTS.refusalScan),
		refusalRecovery: asBoolean(source.refusalRecovery, QINGLAN_CONFIG_DEFAULTS.refusalRecovery),
		stallRecovery: asBoolean(source.stallRecovery, QINGLAN_CONFIG_DEFAULTS.stallRecovery),
		streamGateChars: asInteger(
			source.streamGateChars,
			STREAM_GATE_CHARS,
			STREAM_GATE_CHARS,
			STREAM_GATE_CHARS,
		),
		maxRecoveryStages: asInteger(source.maxRecoveryStages, MAX_RECOVERY_STAGES, 1, MAX_RECOVERY_STAGES),
		dedupeRecovery: asBoolean(source.dedupeRecovery, QINGLAN_CONFIG_DEFAULTS.dedupeRecovery),
		mildRecover: asBoolean(source.mildRecover, QINGLAN_CONFIG_DEFAULTS.mildRecover),
		knowledgeTool: asBoolean(source.knowledgeTool, QINGLAN_CONFIG_DEFAULTS.knowledgeTool),
		expertsTool: asBoolean(source.expertsTool, QINGLAN_CONFIG_DEFAULTS.expertsTool),
		skillLibrary: asBoolean(source.skillLibrary, QINGLAN_CONFIG_DEFAULTS.skillLibrary),
		rewindAction: asBoolean(source.rewindAction, QINGLAN_CONFIG_DEFAULTS.rewindAction),
		updateCenter: asBoolean(source.updateCenter, QINGLAN_CONFIG_DEFAULTS.updateCenter),
		logAudit: asBoolean(source.logAudit, QINGLAN_CONFIG_DEFAULTS.logAudit),
		auditMaxBytes: asInteger(
			source.auditMaxBytes,
			QINGLAN_CONFIG_DEFAULTS.auditMaxBytes,
			4096,
			64 * 1024 * 1024,
		),
		auditKeepFiles: asInteger(source.auditKeepFiles, QINGLAN_CONFIG_DEFAULTS.auditKeepFiles, 1, 10),
		hostPatchIds: asStringArray(source.hostPatchIds, QINGLAN_CONFIG_DEFAULTS.hostPatchIds),
		hostHighRiskEnabled: asBoolean(source.hostHighRiskEnabled, QINGLAN_CONFIG_DEFAULTS.hostHighRiskEnabled),
		triggerMap: safeTriggerMap(source.triggerMap),
	};
}

export function mergeConfig(current: QingLanConfig, patch: QingLanConfigPatch): QingLanConfig {
	const clean: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(patch ?? {})) {
		if (BLOCKED_KEYS.has(key) || value === undefined) continue;
		clean[key] = value;
	}
	return normalizeConfig({ ...current, ...clean });
}

export function promptIdForTier(tier: QingLanTier): QingLanConfig["promptId"] {
	if (tier === "lite") return "qinglan-lite";
	if (tier === "extreme") return "qinglan-dominate";
	return "qinglan-core";
}

export function versionInfo(): { version: string; sdkVersion: string } {
	return { version: QINGLAN_VERSION, sdkVersion: "1.10.0" };
}
