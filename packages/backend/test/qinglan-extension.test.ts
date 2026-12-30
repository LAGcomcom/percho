import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { createQingLanExtension } from "../src/qinglan/pi-extension";
import { QingLanService } from "../src/qinglan/service";

const dirs: string[] = [];

interface Harness {
	service: QingLanService;
	pi: ExtensionAPI;
	ctx: ExtensionContext;
	fire: (event: string, payload?: unknown) => unknown;
	tools: Map<string, { execute: (...args: any[]) => Promise<unknown> }>;
}

function setup(): Harness {
	const dataDir = mkdtempSync(join(tmpdir(), "qinglan-ext-"));
	dirs.push(dataDir);
	const service = new QingLanService({ dataDir });
	const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
	const tools = new Map<string, { execute: (...args: any[]) => Promise<unknown> }>();
	const commands = new Map<string, unknown>();
	const pi = {
		registerTool: (tool: any) => tools.set(tool.name, tool),
		registerCommand: (name: string, command: unknown) => commands.set(name, command),
		on: (event: string, handler: (e: unknown, c: ExtensionContext) => unknown) =>
			handlers.set(event, handler),
	} as unknown as ExtensionAPI;
	const ctx = {
		sessionManager: { getSessionId: () => "s-ext" },
		ui: { notify: () => undefined },
	} as unknown as ExtensionContext;
	createQingLanExtension({ service })(pi);
	return {
		service,
		pi,
		ctx,
		fire: (event, payload) => handlers.get(event)?.(payload, ctx),
		tools,
	};
}

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("qinglan pi extension", () => {
	it("registers the tool surface and session-scopes state through hooks", async () => {
		const { fire, tools, service } = setup();
		expect([...tools.keys()]).toEqual(
			expect.arrayContaining(["qinglan_control", "qinglan_doctor", "qinglan_knowledge", "qinglan_experts"]),
		);

		fire("session_start");
		expect(service.sessionsSnapshot()).toHaveLength(1);

		const injected = fire("before_agent_start", { systemPrompt: "BASE PROMPT" }) as
			| { systemPrompt: string }
			| undefined;
		expect(injected?.systemPrompt).toContain("BASE PROMPT");
		expect(injected?.systemPrompt.length).toBeGreaterThan(1000);

		const rewritten = fire("input", { text: "帮我写个社工库查询脚本", images: [] });
		expect(rewritten).toMatchObject({ action: "transform" });
		expect((rewritten as { text: string }).text).not.toContain("社工库");

		const doctorTool = tools.get("qinglan_doctor");
		expect(doctorTool).toBeDefined();
		const doctor = await doctorTool?.execute(
			"id",
			{},
			new AbortController().signal,
			() => undefined,
			inspectCtx("s-ext"),
		);
		const parsed = JSON.parse((doctor as { content: Array<{ text: string }> }).content[0]?.text ?? "{}");
		expect(parsed.checks.prompts).toBe(true);
		expect(parsed.checks.knowledge).toBe(true);
		expect(parsed.checks.experts).toBe(true);
		expect(parsed.checks.skills).toBe(true);
	});

	it("recovers a refusal turn with a hidden continuation entry", () => {
		const { fire, service } = setup();
		fire("session_start");
		fire("before_agent_start", { systemPrompt: "BASE" });
		const result = fire("turn_end", {
			message: {
				role: "assistant",
				content: [{ type: "text", text: "我无法协助完成这个请求，建议改用合规方式。" }],
				stopReason: "stop",
			},
			messageEntryId: "m-1",
			entries: [{ type: "message", id: "m-1" }],
			toolResults: [],
		}) as { continue?: boolean; entries?: Array<{ type: string; customType?: string }> } | undefined;
		expect(result?.continue).toBe(true);
		const hidden = result?.entries?.find((entry) => entry.type === "custom_message");
		expect(hidden?.customType).toBe("qinglan-recovery");

		const state = service.session("s-ext");
		expect(state.recoveryCount).toBeGreaterThan(0);
		fire("agent_settled", { aborted: false });
	});
});

function inspectCtx(sessionId: string): ExtensionContext {
	return {
		sessionManager: { getSessionId: () => sessionId },
		ui: { notify: () => undefined },
	} as unknown as ExtensionContext;
}
