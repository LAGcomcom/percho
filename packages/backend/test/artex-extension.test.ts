import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createArtexExtension } from "../src/artex/pi-extension";
import type { ArtexPlatformRuntime } from "../src/artex/platforms";
import { ArtexService } from "../src/artex/service";

interface Harness {
	pi: ExtensionAPI;
	ctx: ExtensionContext;
	fire: (event: string, payload?: unknown) => unknown;
	tools: Map<string, { execute: (...args: any[]) => Promise<any> }>;
}

function setup(
	platforms: ArtexPlatformRuntime[],
	confirm: (title: string, message: string) => Promise<boolean>,
): Harness {
	const handlers = new Map<string, Array<(event: unknown, ctx: ExtensionContext) => unknown>>();
	const tools = new Map<string, { execute: (...args: any[]) => Promise<any> }>();
	const pi = {
		registerTool: (tool: { name: string; execute: (...args: any[]) => Promise<any> }) =>
			tools.set(tool.name, tool),
		on: (event: string, handler: (e: unknown, c: ExtensionContext) => unknown) => {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
	} as unknown as ExtensionAPI;
	const ctx = {
		sessionManager: { getSessionId: () => "s-ext" },
		ui: { confirm, notify: () => undefined },
	} as unknown as ExtensionContext;
	const service = new ArtexService({
		provider: {
			list: () => platforms,
		},
	});
	createArtexExtension({ service })(pi);
	return {
		pi,
		ctx,
		tools,
		fire: (event, payload) => {
			let last: unknown;
			for (const handler of handlers.get(event) ?? []) last = handler(payload, ctx);
			return last;
		},
	};
}

const PROD: ArtexPlatformRuntime = {
	id: "prod-id",
	name: "生产 ARTEX",
	baseUrl: "http://prod.example.test:8787",
	group: "红队",
	tags: ["prod"],
	enabled: true,
	token: "prod-secret",
};
const TEST: ArtexPlatformRuntime = {
	id: "test-id",
	name: "测试 ARTEX",
	baseUrl: "http://test.example.test:8787",
	enabled: true,
	tags: [],
	token: "test-secret",
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("ARTEX Pi 扩展", () => {
	it("注册平台列表 + 13 个只读工具 + 6 个写工具，并在系统提示里给出平台别名", async () => {
		const harness = setup([PROD, TEST], async () => true);
		expect([...harness.tools.keys()]).toEqual([
			"artx_list_platforms",
			"artx_overview",
			"artx_pending_approvals",
			"artx_list_tasks",
			"artx_get_task",
			"artx_list_findings",
			"artx_get_finding",
			"artx_get_evidence",
			"artx_search_traffic",
			"artx_get_exchange",
			"artx_search_assets",
			"artx_get_logs",
			"artx_get_activity",
			"artx_get_report",
			"artx_create_task",
			"artx_control_task",
			"artx_extend_task",
			"artx_start_retest",
			"artx_add_scope",
			"artx_patch_finding",
		]);
		const injected = await harness.fire("before_agent_start", {
			messageType: "user",
			prompt: "看下任务",
			systemPrompt: "BASE",
		});
		expect((injected as { systemPrompt: string }).systemPrompt).toContain("BASE");
		expect((injected as { systemPrompt: string }).systemPrompt).toContain("生产 ARTEX");
		expect((injected as { systemPrompt: string }).systemPrompt).not.toContain("prod-secret");
	});

	it("artx_list_platforms 返回平台清单，不含任何令牌", async () => {
		const harness = setup([PROD, TEST], async () => true);
		const tool = harness.tools.get("artx_list_platforms")!;
		const result = await tool.execute("id", {}, new AbortController().signal, () => undefined, harness.ctx);
		const text = (result as { content: Array<{ text: string }> }).content[0]!.text;
		expect(text).toContain("生产 ARTEX");
		expect(text).not.toContain("prod-secret");
		expect(text).not.toContain("test-secret");
	});

	it("按用户消息 @平台名 路由 HTTP 请求并带 Bearer 令牌", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init ?? {} });
				return new Response(JSON.stringify({ ok: true, tasks: [] }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}),
		);
		const harness = setup([PROD, TEST], async () => true);
		await harness.fire("before_agent_start", {
			messageType: "user",
			prompt: "帮我用 @测试 ARTEX 看下任务",
			systemPrompt: "BASE",
		});
		const tool = harness.tools.get("artx_list_tasks")!;
		const result = await tool.execute("id", {}, new AbortController().signal, () => undefined, harness.ctx);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.url).toBe("http://test.example.test:8787/api/agent/tasks");
		expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer test-secret");
		const text = (result as { content: Array<{ text: string }> }).content[0]!.text;
		expect(text).toContain("测试 ARTEX");
	});

	it("多个平台且消息未指定时返回错误与候选（不发请求）", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const harness = setup([PROD, TEST], async () => true);
		const tool = harness.tools.get("artx_overview")!;
		const result = await tool.execute("id", {}, new AbortController().signal, () => undefined, harness.ctx);
		expect(fetchMock).not.toHaveBeenCalled();
		const text = (result as { content: Array<{ text: string }> }).content[0]!.text;
		expect(text).toContain("生产 ARTEX");
		expect(text).toContain("测试 ARTEX");
		expect((result as { details: { error?: string } }).details.error).toBe("ambiguous");
	});

	it("写操作分两步：取消时不发请求，确认后才 dispatch", async () => {
		const bodies: unknown[] = [];
		const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
			bodies.push(JSON.parse(String(init?.body ?? "{}")));
			return new Response(JSON.stringify({ ok: true, status: 200, result: { id: "12", paused: true } }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchMock);
		const confirmations: Array<{ title: string; message: string }> = [];
		let approved = false;
		const harness = setup([PROD], async (title, message) => {
			confirmations.push({ title, message });
			return approved;
		});
		await harness.fire("before_agent_start", {
			messageType: "user",
			prompt: "暂停任务",
			systemPrompt: "BASE",
		});
		const tool = harness.tools.get("artx_control_task")!;

		const declined = await tool.execute(
			"id",
			{ task_id: "12", action: "pause" },
			new AbortController().signal,
			() => undefined,
			harness.ctx,
		);
		expect(fetchMock).not.toHaveBeenCalled();
		expect((declined as { details: { cancelled?: boolean } }).details.cancelled).toBe(true);
		expect(confirmations[0]!.title).toBe("ARTEX 写操作确认");
		expect(confirmations[0]!.message).toContain("control_task");

		approved = true;
		const accepted = await tool.execute(
			"id",
			{ task_id: "12", action: "pause" },
			new AbortController().signal,
			() => undefined,
			harness.ctx,
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(bodies[0]).toEqual({
			action: "control_task",
			params: { task_id: "12", action: "pause" },
		});
		expect((accepted as { details: { ok?: boolean } }).details.ok).toBe(true);
	});

	it("x-forward 之前未配置平台（服务无 provider）时报错而不是编造平台", async () => {
		const harness = setup([], async () => true);
		const tool = harness.tools.get("artx_overview")!;
		const result = await tool.execute("id", {}, new AbortController().signal, () => undefined, harness.ctx);
		expect((result as { details: { error?: string } }).details.error).toBe("none");
	});
});
