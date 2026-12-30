import type {
	QingLanAuditEvent,
	QingLanConfig,
	QingLanConfigPatch,
	QingLanExpert,
	QingLanHostPatch,
	QingLanKnowledgeTopic,
	QingLanSkill,
	QingLanStatus,
	QingLanUpdateInfo,
} from "@percho/shared";

/**
 * The core status/config surface comes directly from @percho/shared.
 * These optional fields are action-backed renderer supplements so the page
 * can remain useful while extended diagnostics are not part of getStatus yet.
 */
export interface QingLanProbeStatus {
	state: "idle" | "pending" | "echoed" | "expired";
	nonce?: string;
	hash?: string;
	issuedAt?: number;
	expiresAt?: number;
	echoedAt?: number;
	latencyMs?: number;
	detail?: string;
}

export interface QingLanInjectionRecord {
	seq: number;
	at: number;
	tier: string;
	prompt: string;
	chars: number;
	fingerprint: string;
	tailReminder?: boolean;
	tailChars?: number;
	probePending?: boolean;
}

export interface QingLanRecoveryRecord {
	id?: string;
	at: number;
	kind: string;
	outcome: string;
	attempt?: number;
	stage?: string;
	chars?: number;
	detail?: string;
}

export interface QingLanEvidence {
	injections: QingLanInjectionRecord[];
	recoveries: QingLanRecoveryRecord[];
}

export interface QingLanWashStatus {
	sessions: number;
	washed: number;
	skipped: number;
	assemblies: number;
	lastBefore?: number;
	lastAfter?: number;
	kept?: string[];
	dropped?: string[];
	requiredBack?: string[];
	toolsDoc?: boolean;
	preview?: string;
}

export interface QingLanEventStreamDiagnostics {
	state: "connected" | "degraded" | "offline";
	transport: string;
	subscriptions: number;
	dropped: number;
	lastEventAt?: number;
	detail?: string;
}

export interface QingLanLicenseInfo {
	name: string;
	spdx: string;
	source: string;
}

export interface QingLanStatusSupplement {
	probe?: QingLanProbeStatus;
	evidence?: QingLanEvidence;
	wash?: QingLanWashStatus;
	eventStream?: QingLanEventStreamDiagnostics;
	license?: QingLanLicenseInfo;

	injectionStrategy?: string;
	capabilityBaseline?: {
		knowledge?: QingLanKnowledgeTopic[];
		experts?: QingLanExpert[];
		skills?: QingLanSkill[];
	};
}

export interface QingLanPromptSupplement {
	main?: string;
	tail?: string;
	finalSystemSegment?: string;
	anchorPath?: string;
	washPreview?: string;
}

export type QingLanUpdateView = QingLanUpdateInfo & {
	staged?: boolean;
	installed?: boolean;
	rollbackAvailable?: boolean;
};

export type QingLanStatusView = Omit<QingLanStatus, "prompt"> &
	Omit<QingLanStatusSupplement, "update"> & {
		prompt: QingLanStatus["prompt"] & QingLanPromptSupplement;
		update?: QingLanUpdateView;
	};

export type QingLanTabId =
	| "status"
	| "tier"
	| "wash"
	| "adversarial"
	| "evidence"
	| "capability"
	| "host"
	| "update"
	| "prompt"
	| "about";

export interface QingLanKnowledgeSearchResult {
	id: string;
	title: string;
	snippet: string;
}

export interface QingLanRewindPlan {
	canApply: boolean;
	session?: string;
	turn?: string;
	text: string;
}

export interface QingLanHostSummary {
	total: number;
	groups: number;
	standard: number;
	high: number;
	selected: number;
	unsupported: number;
	applied: number;
}

export interface QingLanHostInfo {
	version: string;
	surface: string;
	root: string;
}

export interface QingLanHostStatusResult {
	ok: boolean;
	host?: QingLanHostInfo;
	summary?: Partial<QingLanHostSummary>;
	patches?: QingLanHostPatch[];
	officialFilesTouched?: boolean;
	error?: string;
}

export interface QingLanHostPlanResult extends Partial<QingLanHostStatusResult> {
	plan?: QingLanHostStatusResult;
	applied?: number;
	reverted?: number;
	summary?: Partial<QingLanHostSummary>;
}

export interface QingLanUpdateActionData {
	ok?: boolean;
	current?: string;
	latest?: string;
	hasUpdate?: boolean;
	assetName?: string;
	sha256?: string;
	staged?: boolean;
	installed?: boolean;
	rollbackAvailable?: boolean;
	restartRequired?: boolean;
	error?: string;
}

export type QingLanActionResultData = unknown;

export interface QingLanConfigReader {
	enabled: QingLanConfig["enabled"];
	tier: QingLanConfig["tier"];
	washMode: QingLanConfig["washMode"];
	washDropContexts: QingLanConfig["washDropContexts"];
	tailReminder: QingLanConfig["tailReminder"];
	refusalScan: QingLanConfig["refusalScan"];
	refusalRetry: QingLanConfig["refusalRetry"];
	recoveryMaxRetries: QingLanConfig["recoveryMaxRetries"];
	autoResend: QingLanConfig["autoResend"];
	escapeRewrite: QingLanConfig["escapeRewrite"];
	stallRecover: boolean;
	sessionEnabled: boolean;
	mainPrompt: string;
	tailPrompt: string;
}

export type QingLanAuditRow = QingLanAuditEvent;
export type QingLanConfigMutation = QingLanConfigPatch;
