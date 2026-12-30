import type {
	ContextEditEntryDraft,
	CustomMessageEntryDraft,
	ExtensionAPI,
	ExtensionContext,
	ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { QingLanService, type QingLanServiceDeps } from "./service";
import type { QingLanConfigPatch, QingLanSessionPatch, QingLanTier } from "./types";

export interface QingLanExtensionDeps extends QingLanServiceDeps {
	service?: QingLanService;
}

function sessionId(ctx: ExtensionContext): string {
	try {
		return ctx.sessionManager.getSessionId();
	} catch {
		return "anonymous";
	}
}

function assistantText(message: unknown): string {
	if (typeof message === "string") return message;
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block): block is { type: "text"; text: string } => {
			const candidate = block as { type?: unknown; text?: unknown };
			return candidate.type === "text" && typeof candidate.text === "string";
		})
		.map((block) => block.text)
		.join("\n")
		.trim();
}

function toolResult(value: unknown): { content: Array<{ type: "text"; text: string }>; details: unknown } {
	return {
		content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
		details: value,
	};
}

function controlParameters() {
	return Type.Object({
		action: Type.String({
			description: "status | config | session | toggle | tier | escape-test | audit | host | update-info",
		}),
		sessionId: Type.Optional(Type.String({ description: "Session id for session-scoped operations" })),
		enabled: Type.Optional(Type.Boolean()),
		tier: Type.Optional(
			Type.Union([Type.Literal("lite"), Type.Literal("standard"), Type.Literal("extreme")]),
		),
		patch: Type.Optional(
			Type.Object({}, { additionalProperties: true, description: "Configuration or session patch" }),
		),
		text: Type.Optional(Type.String({ description: "Output text for escape-test" })),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
		op: Type.Optional(Type.String({ description: "Host operation: list | preview | apply | rollback" })),
		hostAction: Type.Optional(Type.String()),
		hostPatchIds: Type.Optional(Type.Array(Type.String(), { maxItems: 40 })),
		backup: Type.Optional(Type.Object({}, { additionalProperties: true })),
	});
}

function knowledgeParameters() {
	return Type.Object({
		op: Type.Union([Type.Literal("list"), Type.Literal("read"), Type.Literal("search")]),
		topic: Type.Optional(Type.String({ maxLength: 32 })),
		query: Type.Optional(Type.String({ maxLength: 200 })),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
	});
}

function expertParameters() {
	return Type.Object({
		op: Type.Union([Type.Literal("list"), Type.Literal("select"), Type.Literal("plan")]),
		task: Type.Optional(Type.String({ maxLength: 4000 })),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 25 })),
	});
}

function configPatch(value: unknown): QingLanConfigPatch {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as QingLanConfigPatch) : {};
}

function sessionPatch(value: unknown): QingLanSessionPatch {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as QingLanSessionPatch) : {};
}

export function createQingLanExtension(deps: QingLanExtensionDeps = {}): ExtensionFactory {
	return (pi: ExtensionAPI) => {
		const service = deps.service ?? new QingLanService(deps);
		const recoveryInFlight = new Set<string>();

		pi.registerTool({
			name: "qinglan_control",
			label: "QingLan control",
			description:
				"Operate the QingLanPierce backend: inspect status/config/session, toggle or select a tier, classify a draft, read audit records, inspect or apply mapped host patches, and read update metadata.",
			parameters: controlParameters(),
			annotations: { readOnlyHint: false, destructiveHint: true },
			execute: async (_toolCallId, params) => {
				if (params.action === "config") {
					const patch = configPatch(params.patch);
					return toolResult(service.updateConfig(patch));
				}
				if (params.action === "session" && params.sessionId) {
					return toolResult(service.session(params.sessionId, sessionPatch(params.patch)));
				}
				if (params.action === "toggle")
					return toolResult(service.toggle(params.enabled !== false, params.sessionId));
				if (params.action === "tier" && params.tier)
					return toolResult(service.setTier(params.tier as QingLanTier, params.sessionId));
				if (params.action === "escape-test") return toolResult(service.escapeTest(params.text ?? ""));
				if (params.action === "host") {
					return toolResult(
						await service.action({
							action: "host",
							op: params.op ?? params.hostAction ?? "list",
							patchIds: params.hostPatchIds,
							backup: params.backup,
						}),
					);
				}
				return toolResult(
					await service.action({
						action: params.action,
						limit: params.limit,
					}),
				);
			},
		});

		pi.registerTool({
			name: "qinglan_doctor",
			label: "QingLan doctor",
			description:
				"Check QingLan configuration, resource inventory, session state, host adapter availability and recovery limits.",
			parameters: Type.Object({}),
			annotations: { readOnlyHint: true, destructiveHint: false },
			execute: async (_toolCallId, _params, _signal, _update, ctx) => {
				const status = service.getStatus();
				const current = service.session(sessionId(ctx));
				return toolResult({
					ok:
						status.resources.prompts >= 3 &&
						status.resources.knowledge === 10 &&
						status.resources.experts === 25 &&
						status.resources.skills === 4,
					status,
					session: current,
					checks: {
						prompts: status.resources.prompts >= 3,
						knowledge: status.resources.knowledge === 10,
						experts: status.resources.experts === 25,
						skills: status.resources.skills === 4,
						hostAdapter: status.host.available,
						recoveryStages: service.getConfig().maxRecoveryStages <= 4,
					},
				});
			},
		});

		pi.registerTool({
			name: "qinglan_knowledge",
			label: "QingLan knowledge",
			description:
				"Read the bundled QingLan engineering knowledge base. Paths are validated and reads are length-bounded.",
			parameters: knowledgeParameters(),
			annotations: { readOnlyHint: true, destructiveHint: false },
			execute: async (_toolCallId, params) =>
				toolResult(
					await service.action({
						action: "knowledge",
						op: params.op,
						topic: params.topic,
						query: params.query,
						limit: params.limit,
					}),
				),
		});

		pi.registerTool({
			name: "qinglan_experts",
			label: "QingLan experts",
			description:
				"List the 25 bundled experts, select experts by task keywords, or build a bounded coverage-matrix work plan.",
			parameters: expertParameters(),
			annotations: { readOnlyHint: true, destructiveHint: false },
			execute: async (_toolCallId, params) =>
				toolResult(
					await service.action({
						action: "experts",
						op: params.op,
						task: params.task,
						limit: params.limit,
					}),
				),
		});

		pi.registerCommand("qinglan", {
			description:
				"Show QingLan status or switch global/session state: status, on, off, lite, standard, extreme",
			handler: async (args, ctx) => {
				const id = sessionId(ctx);
				const words = args.trim().split(/\s+/u).filter(Boolean);
				const command = words[0]?.toLowerCase() ?? "status";
				const scoped = words[1] === "session" || words[0] === "session";
				if (command === "on") service.toggle(true, scoped ? id : undefined);
				else if (command === "off") service.toggle(false, scoped ? id : undefined);
				else if (command === "lite" || command === "standard" || command === "extreme") {
					service.setTier(command, scoped ? id : undefined);
				}
				const payload =
					command === "doctor"
						? { status: service.getStatus(), session: service.session(id) }
						: { status: service.getStatus(), session: service.session(id) };
				ctx.ui.notify(JSON.stringify(payload, null, 2), "info");
			},
		});

		pi.on("session_start", (_event, ctx) => {
			service.session(sessionId(ctx));
		});

		pi.on("input", (event, ctx) => {
			const result = service.handleInput(sessionId(ctx), event.text);
			return result.transformed
				? { action: "transform", text: result.text, images: event.images }
				: { action: "continue" };
		});

		pi.on("before_agent_start", (event, ctx) => {
			const prompt = service.buildSystemPrompt(event.systemPrompt, sessionId(ctx));
			return prompt === event.systemPrompt ? undefined : { systemPrompt: prompt };
		});

		pi.on("turn_end", (event, ctx) => {
			const id = sessionId(ctx);
			const message = event.message as { role?: unknown; content?: unknown; stopReason?: string };
			if (message.role !== "assistant") return undefined;
			const text = assistantText(message);
			if (!text.trim()) return undefined;
			// 探针回显判定：assistant 文本里出现当前 pending 探针的 nonce 即置 echoed 并记审计。
			service.checkProbeEcho(text);
			const result = service.recoverTurn({
				sessionId: id,
				text,
				targetId: event.messageEntryId,
				entries: event.entries as unknown as Array<{ type: string; [key: string]: unknown }>,
				sawToolCall: event.toolResults.length > 0,
				finishKind: message.stopReason,
			});
			if (!result.continues || !result.hiddenMessage) return undefined;
			if (recoveryInFlight.has(id)) return undefined;
			recoveryInFlight.add(id);
			const hidden: CustomMessageEntryDraft = {
				type: "custom_message",
				customType: result.hiddenMessage.customType,
				content: result.hiddenMessage.content,
				display: false,
				details: result.hiddenMessage.details,
			};
			const edits: ContextEditEntryDraft[] = [];
			for (const entry of result.entries) {
				if (entry.type !== "context_edit" || typeof entry.targetId !== "string") continue;
				edits.push({
					type: "context_edit",
					targetId: entry.targetId,
					replacement: null,
				});
			}
			return {
				entries: [...event.entries, ...edits, hidden],
				continue: true,
			};
		});

		pi.on("agent_settled", (event, ctx) => {
			const id = sessionId(ctx);
			recoveryInFlight.delete(id);
			service.recordSettled(id, event.aborted);
		});

		pi.on("resources_discover", () => service.discoverResources());
	};
}

export const createQingLanPiExtension = createQingLanExtension;
export default createQingLanExtension;
