/**
 * ARTEX 多平台 Pi 扩展：artx_list_platforms + 13 个只读工具 + 6 个写工具。
 * - 平台由注入的 ArtexService 提供（桌面端来自 main 进程 safeStorage 仓库）。
 * - 对话里用 @平台名 或直接写平台名解析；无指定且唯一启用平台时自动使用；否则返回候选让模型反问。
 * - 写工具执行前用 ctx.ui.confirm → Percho 原生确认卡片二次确认。
 */
import type {
	ExtensionAPI,
	ExtensionContext,
	ExtensionFactory,
	ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ArtexResponse } from "./client";
import type { ArtexPlatformResolution, ArtexPlatformRuntime } from "./platforms";
import type { ArtexService } from "./service";

export interface ArtexExtensionDeps {
	service?: ArtexService;
}

function sessionId(ctx: ExtensionContext): string {
	try {
		return ctx.sessionManager.getSessionId();
	} catch {
		return "anonymous";
	}
}

const MAX_TEXT = 24000;

function clip(text: string, max = MAX_TEXT): string {
	if (text.length <= max) return text;
	return `${text.slice(0, max)}\n…（截断，共 ${text.length} 字符）`;
}

/** 写操作确认里屏蔽口令类字段，避免把敏感值回显在对话框。 */
function sanitizeForDisplay(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sanitizeForDisplay);
	if (!value || typeof value !== "object") return value;
	const out: Record<string, unknown> = {};
	for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
		if (/^(password|token|secret)$/iu.test(key) && typeof inner === "string" && inner) {
			out[key] = "***";
		} else {
			out[key] = sanitizeForDisplay(inner);
		}
	}
	return out;
}

function textResult(text: string, details: unknown = {}) {
	return { content: [{ type: "text" as const, text }], details };
}

function resolutionError(resolution: Extract<ArtexPlatformResolution, { ok: false }>) {
	return textResult(resolution.error, {
		error: resolution.code,
		candidates: resolution.candidates,
		...(resolution.ambiguous ? { ambiguous: resolution.ambiguous } : {}),
	});
}

function responseResult(platform: ArtexPlatformRuntime, response: ArtexResponse, title = "") {
	const name = platform.name;
	if (!response.ok) {
		const body = typeof response.data === "string" ? response.data : "";
		const extra = body && body !== response.error ? `\n${clip(body, 2000)}` : "";
		return textResult(
			`ARTEX 平台「${name}」请求失败（HTTP ${response.status || "网络"}）：${response.error}${extra}`,
			{ ok: false, platform: name, baseUrl: platform.baseUrl, status: response.status, error: true },
		);
	}
	const body =
		typeof response.data === "string" ? response.data : JSON.stringify(response.data ?? null, null, 2);
	const header = `ARTEX 平台「${name}」${title ? ` · ${title}` : ""}`;
	return textResult(`${header}\n${clip(body)}`, {
		ok: true,
		platform: name,
		baseUrl: platform.baseUrl,
		status: response.status,
	});
}

function omitUndefined(record: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(record)) {
		if (value !== undefined) out[key] = value;
	}
	return out;
}

function platformParam() {
	return Type.Optional(
		Type.String({
			description: "ARTEX 平台名（或 @平台名 / 平台 ID）。省略时按用户消息里的 @平台名 或唯一启用平台解析。",
		}),
	);
}

export function createArtexExtension(deps: ArtexExtensionDeps = {}): ExtensionFactory {
	return (pi: ExtensionAPI) => {
		const service = deps.service;
		const lastMessage = new Map<string, string>();

		// 记录每个会话最近的用户输入，供工具做 @平台名 解析
		pi.on("input", (event, ctx) => {
			lastMessage.set(sessionId(ctx), event.text ?? "");
			return undefined;
		});
		pi.on("before_agent_start", async (event, ctx) => {
			if (event.messageType === "user" && typeof event.prompt === "string") {
				lastMessage.set(sessionId(ctx), event.prompt);
			}
			if (!service) return undefined;
			const platforms = (await service.enabledPlatforms()).filter((platform) => platform.token);
			if (!platforms.length) return undefined;
			const lines = platforms.map(
				(platform) => `- ${platform.name}${platform.group ? `（${platform.group}）` : ""}`,
			);
			const block = `\n\n<artex_platforms>\n可用的 ARTEX 平台（调用 artx_* 工具时可用 platform 参数指定；用户消息里的 @平台名 也会自动匹配）：\n${lines.join("\n")}\n</artex_platforms>`;
			return { systemPrompt: `${event.systemPrompt}${block}` };
		});

		async function resolvePlatform(
			ctx: ExtensionToolContext,
			explicit: string | undefined,
		): Promise<
			| { platform: ArtexPlatformRuntime; error?: undefined }
			| { platform?: undefined; error: ReturnType<typeof resolutionError> }
		> {
			if (!service) {
				return {
					error: textResult("ARTEX 扩展未接入平台来源（当前执行环境未配置 ARTEX 多平台管理）。", {
						error: "no-service",
					}),
				};
			}
			const messageText = lastMessage.get(sessionId(ctx)) ?? "";
			const resolution = await service.resolve({ explicit, messageText });
			if (!resolution.ok) return { error: resolutionError(resolution) };
			return { platform: resolution.platform };
		}

		async function confirmWrite(
			ctx: ExtensionToolContext,
			platform: ArtexPlatformRuntime,
			action: string,
			params: Record<string, unknown>,
		): Promise<boolean> {
			const detail = clip(JSON.stringify(sanitizeForDisplay(omitUndefined(params)), null, 2), 4000);
			const message = `平台：${platform.name}（${platform.baseUrl}）\n动作：${action}\n参数：\n${detail}`;
			try {
				if (typeof ctx?.ui?.confirm !== "function") return false;
				return await ctx.ui.confirm("ARTEX 写操作确认", message);
			} catch {
				return false;
			}
		}

		// ── 平台列表（只读） ────────────────────────────────────────────────
		pi.registerTool({
			name: "artx_list_platforms",
			label: "ARTEX list platforms",
			description: "列出当前 Percho 中配置的 ARTEX 平台（名称、分组、标签、地址、启用状态）。不返回令牌。",
			parameters: Type.Object({}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, _params, _signal, _onUpdate, ctx) => {
				if (!service) {
					return textResult("ARTEX 扩展未接入平台来源。", { error: "no-service" });
				}
				const platforms = await service.platforms();
				const view = platforms.map((platform) => ({
					id: platform.id,
					name: platform.name,
					baseUrl: platform.baseUrl,
					...(platform.group ? { group: platform.group } : {}),
					tags: platform.tags,
					enabled: platform.enabled,
					tokenConfigured: Boolean(platform.token),
				}));
				const lines = view.length
					? view
							.map(
								(item) =>
									`- ${item.name}${item.group ? `（${item.group}）` : ""} · ${item.baseUrl}${item.enabled ? "" : " [已停用]"}${item.tokenConfigured ? "" : " [未配置令牌]"}`,
							)
							.join("\n")
					: "（尚无配置的 ARTEX 平台）";
				return textResult(`已配置 ARTEX 平台：\n${lines}\n\n${JSON.stringify(view, null, 2)}`, {
					platforms: view,
				});
			},
		});

		// ── 13 个只读工具 ───────────────────────────────────────────────────
		pi.registerTool({
			name: "artx_overview",
			label: "ARTEX overview",
			description: "获取 ARTEX 实例总览：任务/发现/待审批/流量交换数、版本、引擎就绪状态。",
			parameters: Type.Object({ platform: platformParam() }),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				return responseResult(target.platform, await service!.client(target.platform).overview());
			},
		});

		pi.registerTool({
			name: "artx_pending_approvals",
			label: "ARTEX pending approvals",
			description: "查看 ARTEX 待审批的工具调用拦截（只读；审批只能由操作员在 ARTEX UI 完成）。",
			parameters: Type.Object({ platform: platformParam() }),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				return responseResult(target.platform, await service!.client(target.platform).approvals());
			},
		});

		pi.registerTool({
			name: "artx_list_tasks",
			label: "ARTEX list tasks",
			description: "列出 ARTEX 任务（可按 company 公司 ID 过滤）。",
			parameters: Type.Object({
				platform: platformParam(),
				company: Type.Optional(Type.String({ description: "公司 ID 过滤" })),
			}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				return responseResult(
					target.platform,
					await service!.client(target.platform).tasks(omitUndefined({ company: params.company })),
				);
			},
		});

		pi.registerTool({
			name: "artx_get_task",
			label: "ARTEX get task",
			description: "获取 ARTEX 任务详情卡（任务、结果统计、目标、约束、范围、待审批摘要）。",
			parameters: Type.Object({
				platform: platformParam(),
				task_id: Type.String({ description: "任务 ID" }),
			}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				return responseResult(target.platform, await service!.client(target.platform).task(params.task_id));
			},
		});

		pi.registerTool({
			name: "artx_list_findings",
			label: "ARTEX list findings",
			description:
				"检索 ARTEX 漏洞列表。支持 task / task_id / severity / status / report_state / verification_status / vulnclass / q / sort / asset_scope / company / page / limit。",
			parameters: Type.Object({
				platform: platformParam(),
				task: Type.Optional(Type.String({ description: "任务内节点视图（任务 ID）" })),
				task_id: Type.Optional(Type.String({ description: "全局表任务过滤；可为 __unassigned__" })),
				severity: Type.Optional(Type.String()),
				status: Type.Optional(Type.String()),
				report_state: Type.Optional(Type.String()),
				verification_status: Type.Optional(Type.String()),
				vulnclass: Type.Optional(Type.String()),
				q: Type.Optional(Type.String({ description: "关键字" })),
				sort: Type.Optional(Type.String({ description: "severity | time" })),
				asset_scope: Type.Optional(Type.String()),
				company: Type.Optional(Type.String()),
				page: Type.Optional(Type.Number()),
				limit: Type.Optional(Type.Number()),
			}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				const { platform: _ignored, ...query } = params as Record<string, unknown>;
				return responseResult(
					target.platform,
					await service!.client(target.platform).findings(omitUndefined(query)),
				);
			},
		});

		pi.registerTool({
			name: "artx_get_finding",
			label: "ARTEX get finding",
			description: "获取单个漏洞档案（独立 findings 表 ID / finding_id）。",
			parameters: Type.Object({
				platform: platformParam(),
				finding_id: Type.String({ description: "独立漏洞 ID（finding_id）" }),
			}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				return responseResult(
					target.platform,
					await service!.client(target.platform).finding(params.finding_id),
				);
			},
		});

		pi.registerTool({
			name: "artx_get_evidence",
			label: "ARTEX get evidence",
			description:
				"读取漏洞绑定的流量证据正文（不给 binding 返回全部绑定+4KiB 预览；给 binding 可指定 side/offset/length 分页）。",
			parameters: Type.Object({
				platform: platformParam(),
				finding_id: Type.String({ description: "独立漏洞 ID" }),
				binding: Type.Optional(Type.Number()),
				side: Type.Optional(Type.String({ description: "request | response" })),
				offset: Type.Optional(Type.Number()),
				length: Type.Optional(Type.Number()),
			}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				return responseResult(
					target.platform,
					await service!.client(target.platform).evidence(
						params.finding_id,
						omitUndefined({
							binding: params.binding,
							side: params.side,
							offset: params.offset,
							length: params.length,
						}),
					),
				);
			},
		});

		pi.registerTool({
			name: "artx_search_traffic",
			label: "ARTEX search traffic",
			description:
				"检索 ARTEX 流量元数据（不返回正文）。支持 host/method/path/status/q/body/task_id/rewritten/resp_min/resp_max/since/until/sort/order/page/size/company。",
			parameters: Type.Object({
				platform: platformParam(),
				host: Type.Optional(Type.String()),
				method: Type.Optional(Type.String()),
				path: Type.Optional(Type.String()),
				status: Type.Optional(Type.String()),
				q: Type.Optional(Type.String()),
				body: Type.Optional(Type.String()),
				task_id: Type.Optional(Type.String()),
				rewritten: Type.Optional(Type.Boolean()),
				resp_min: Type.Optional(Type.Number()),
				resp_max: Type.Optional(Type.Number()),
				since: Type.Optional(Type.String()),
				until: Type.Optional(Type.String()),
				sort: Type.Optional(Type.String({ description: "ts | status | resp_len" })),
				order: Type.Optional(Type.String({ description: "desc | asc" })),
				page: Type.Optional(Type.Number()),
				size: Type.Optional(Type.Number()),
				company: Type.Optional(Type.String()),
			}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				const { platform: _ignored, ...query } = params as Record<string, unknown>;
				return responseResult(
					target.platform,
					await service!.client(target.platform).traffic(omitUndefined(query)),
				);
			},
		});

		pi.registerTool({
			name: "artx_get_exchange",
			label: "ARTEX get exchange",
			description: "读取单条流量交换详情；full=true 时不裁剪正文（默认截断）。",
			parameters: Type.Object({
				platform: platformParam(),
				exchange_id: Type.String({ description: "流量交换 ID" }),
				full: Type.Optional(Type.Boolean()),
			}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				return responseResult(
					target.platform,
					await service!.client(target.platform).exchange(params.exchange_id, params.full === true),
				);
			},
		});

		pi.registerTool({
			name: "artx_search_assets",
			label: "ARTEX search assets",
			description: "检索 ARTEX 资产：type / dsl / task_id / company_id / limit / offset。",
			parameters: Type.Object({
				platform: platformParam(),
				type: Type.Optional(Type.String()),
				dsl: Type.Optional(Type.String()),
				task_id: Type.Optional(Type.String()),
				company_id: Type.Optional(Type.String()),
				limit: Type.Optional(Type.Number()),
				offset: Type.Optional(Type.Number()),
			}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				const { platform: _ignored, ...query } = params as Record<string, unknown>;
				return responseResult(
					target.platform,
					await service!.client(target.platform).assets(omitUndefined(query)),
				);
			},
		});

		pi.registerTool({
			name: "artx_get_logs",
			label: "ARTEX logs",
			description: "读取 ARTEX 最近后端日志（环形缓冲）：since 游标 + limit。",
			parameters: Type.Object({
				platform: platformParam(),
				since: Type.Optional(Type.Number()),
				limit: Type.Optional(Type.Number()),
			}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				return responseResult(
					target.platform,
					await service!
						.client(target.platform)
						.logs(omitUndefined({ since: params.since, limit: params.limit })),
				);
			},
		});

		pi.registerTool({
			name: "artx_get_activity",
			label: "ARTEX activity",
			description: "读取任务活动流：task（可写 active）、since、limit、intent。",
			parameters: Type.Object({
				platform: platformParam(),
				task: Type.String({ description: "任务 ID，或 active" }),
				since: Type.Optional(Type.Number()),
				limit: Type.Optional(Type.Number()),
				intent: Type.Optional(Type.String()),
			}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				return responseResult(
					target.platform,
					await service!.client(target.platform).activity(
						omitUndefined({
							task: params.task,
							since: params.since,
							limit: params.limit,
							intent: params.intent,
						}),
					),
				);
			},
		});

		pi.registerTool({
			name: "artx_get_report",
			label: "ARTEX report",
			description: "获取任务报告（默认 Markdown 文本；task 可写 active）。",
			parameters: Type.Object({
				platform: platformParam(),
				task: Type.String({ description: "任务 ID，或 active" }),
				format: Type.Optional(Type.String({ description: "markdown（默认）| html" })),
			}),
			annotations: { readOnlyHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const target = await resolvePlatform(ctx, params.platform);
				if (!target.platform) return target.error;
				const format = params.format && params.format !== "markdown" ? params.format : undefined;
				return responseResult(
					target.platform,
					await service!.client(target.platform).report(omitUndefined({ task: params.task, format })),
					"report",
				);
			},
		});

		// ── 6 个写工具（dispatch，先确认） ──────────────────────────────────
		async function writeAction(
			ctx: ExtensionToolContext,
			platformRef: string | undefined,
			action: string,
			params: Record<string, unknown>,
		) {
			const target = await resolvePlatform(ctx, platformRef);
			if (!target.platform) return target.error;
			const approved = await confirmWrite(ctx, target.platform, action, params);
			if (!approved) {
				return textResult(`操作员取消了 ARTEX 写操作 ${action}（平台：${target.platform.name}）。`, {
					ok: false,
					cancelled: true,
					platform: target.platform.name,
					action,
				});
			}
			return responseResult(target.platform, await service!.client(target.platform).dispatch(action, params));
		}

		pi.registerTool({
			name: "artx_create_task",
			label: "ARTEX create task",
			description:
				"在 ARTEX 创建并启动新任务（goal 必填，长度≥80字节且含目标，或写 [targetless]）。调用前会弹出确认。",
			parameters: Type.Object({
				platform: platformParam(),
				description: Type.Optional(Type.String()),
				goal: Type.String({ description: "任务目标" }),
				name: Type.Optional(Type.String()),
				company_ids: Type.Optional(Type.Array(Type.Number())),
				source_task_ids: Type.Optional(Type.Array(Type.String())),
				timeout_seconds: Type.Optional(Type.Number()),
				turbo: Type.Optional(Type.Boolean()),
				target_gate: Type.Optional(Type.Boolean()),
				seed_first_intent: Type.Optional(Type.Boolean()),
				coverage_enabled: Type.Optional(Type.Boolean()),
				task_mode: Type.Optional(Type.String()),
				coverage_profile: Type.Optional(Type.String()),
				credentials: Type.Optional(
					Type.Array(
						Type.Object(
							{},
							{ additionalProperties: true, description: "任务测试账号 {domain,username,password?,note?}" },
						),
					),
				),
				intercept_rules: Type.Optional(Type.Array(Type.Object({}, { additionalProperties: true }))),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const { platform: platformRef, ...rest } = params as Record<string, unknown>;
				return writeAction(ctx, platformRef as string | undefined, "create_task", omitUndefined(rest));
			},
		});

		pi.registerTool({
			name: "artx_control_task",
			label: "ARTEX control task",
			description: "控制 ARTEX 任务：pause | resume | resume_planning。调用前会弹出确认。",
			parameters: Type.Object({
				platform: platformParam(),
				task_id: Type.String(),
				action: Type.Union([Type.Literal("pause"), Type.Literal("resume"), Type.Literal("resume_planning")]),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const { platform: platformRef, ...rest } = params as Record<string, unknown>;
				return writeAction(ctx, platformRef as string | undefined, "control_task", rest);
			},
		});

		pi.registerTool({
			name: "artx_extend_task",
			label: "ARTEX extend task",
			description: "延长 ARTEX 任务截止时间（seconds 1..3600）。调用前会弹出确认。",
			parameters: Type.Object({
				platform: platformParam(),
				task_id: Type.String(),
				seconds: Type.Number(),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const { platform: platformRef, ...rest } = params as Record<string, unknown>;
				return writeAction(ctx, platformRef as string | undefined, "extend_task", rest);
			},
		});

		pi.registerTool({
			name: "artx_start_retest",
			label: "ARTEX start retest",
			description: "对独立漏洞 ID 发起复测（notes 可选）。调用前会弹出确认。",
			parameters: Type.Object({
				platform: platformParam(),
				finding_id: Type.Number(),
				notes: Type.Optional(Type.String()),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const { platform: platformRef, ...rest } = params as Record<string, unknown>;
				return writeAction(ctx, platformRef as string | undefined, "start_retest", omitUndefined(rest));
			},
		});

		pi.registerTool({
			name: "artx_add_scope",
			label: "ARTEX add scope",
			description:
				"给 ARTEX 任务增加操作员授权范围（kind: company|root_domain|subdomain|ip|cidr|icp|keyword|app）。调用前会弹出确认。",
			parameters: Type.Object({
				platform: platformParam(),
				task_id: Type.String(),
				kind: Type.String(),
				value: Type.String(),
				reason: Type.Optional(Type.String()),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const { platform: platformRef, ...rest } = params as Record<string, unknown>;
				return writeAction(ctx, platformRef as string | undefined, "add_scope", omitUndefined(rest));
			},
		});

		pi.registerTool({
			name: "artx_patch_finding",
			label: "ARTEX patch finding",
			description:
				"更新漏洞字段（finding_id 必填；status/severity/report_state/name/vulnclass 至少提供一个）。调用前会弹出确认。",
			parameters: Type.Object({
				platform: platformParam(),
				finding_id: Type.Number(),
				status: Type.Optional(Type.String()),
				severity: Type.Optional(Type.String()),
				report_state: Type.Optional(Type.String()),
				name: Type.Optional(Type.String()),
				vulnclass: Type.Optional(Type.String()),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true },
			execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
				const { platform: platformRef, ...rest } = params as Record<string, unknown>;
				const patch = omitUndefined(rest);
				if (Object.keys(patch).filter((key) => key !== "finding_id").length === 0) {
					return textResult(
						"artx_patch_finding 需要至少一个可更新字段（status/severity/report_state/name/vulnclass）。",
						{
							error: "missing-fields",
						},
					);
				}
				return writeAction(ctx, platformRef as string | undefined, "patch_finding", patch);
			},
		});
	};
}
