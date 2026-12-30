import { describe, expect, it } from "vitest";
import {
	type ArtexPlatformRuntime,
	matchMentionedArtexPlatform,
	resolveArtexPlatform,
} from "../src/artex/platforms";

function platform(
	partial: Partial<ArtexPlatformRuntime> & { id: string; name: string },
): ArtexPlatformRuntime {
	return {
		baseUrl: `http://${partial.name.toLowerCase()}.test:8787`,
		tags: [],
		enabled: true,
		token: "token",
		...partial,
	};
}

const A = platform({ id: "a", name: "生产 ARTEX", group: "红队" });
const B = platform({ id: "b", name: "测试 ARTEX", group: "测试" });
const LONG = platform({ id: "long", name: "生产 ARTEX 二区" });
const DISABLED = platform({ id: "off", name: "停用的平台", enabled: false });

describe("ARTEX 平台解析", () => {
	it("显式参数按名称或 ID 解析，停用平台报 disabled", () => {
		expect(resolveArtexPlatform([A, B], { explicit: "生产 ARTEX" })).toMatchObject({
			ok: true,
			via: "explicit",
		});
		expect(resolveArtexPlatform([A, B], { explicit: "b" })).toMatchObject({
			ok: true,
			platform: { id: "b" },
		});
		const disabled = resolveArtexPlatform([A, DISABLED], { explicit: "停用的平台" });
		expect(disabled).toMatchObject({ ok: false, code: "disabled" });
	});

	it("@平台名 优先于自然语言，并返回最长匹配", () => {
		const hit = resolveArtexPlatform([A, LONG], { messageText: "帮我看一下 @生产 ARTEX 的任务" });
		expect(hit).toMatchObject({ ok: true, platform: { id: "a" }, via: "mention" });
		const longest = resolveArtexPlatform([A, LONG], { messageText: "帮我看 @生产 ARTEX 二区 的任务" });
		expect(longest).toMatchObject({ ok: true, platform: { id: "long" }, via: "mention" });
	});

	it("多个平台且消息未指定 → ambiguous 并列出候选", () => {
		const resolution = resolveArtexPlatform([A, B], { messageText: "看下任务" });
		expect(resolution.ok).toBe(false);
		if (!resolution.ok) {
			expect(resolution.code).toBe("ambiguous");
			expect(resolution.candidates.map((item) => item.name)).toEqual(["生产 ARTEX", "测试 ARTEX"]);
		}
	});

	it("只有一个启用平台时自动使用；全部停用时返回 none", () => {
		expect(resolveArtexPlatform([A, DISABLED], { messageText: "看下任务" })).toMatchObject({
			ok: true,
			platform: { id: "a" },
			via: "single",
		});
		expect(resolveArtexPlatform([DISABLED], { messageText: "看下任务" })).toMatchObject({
			ok: false,
			code: "none",
		});
	});

	it("自然语言平台名可命中，短名仅接受 @ 显式提及", () => {
		const short = platform({ id: "s", name: "A" });
		expect(matchMentionedArtexPlatform([short], "来个 a")).toEqual({ kind: "none" });
		expect(matchMentionedArtexPlatform([short], "用 @A 看任务")).toMatchObject({ kind: "found" });
		expect(resolveArtexPlatform([A, B], { messageText: "请管理 测试 ARTEX 这个平台" })).toMatchObject({
			ok: true,
			platform: { id: "b" },
		});
	});

	it("同名长度多个匹配 → ambiguous；未知显式平台 → not-found", () => {
		const x = platform({ id: "x", name: "平台甲" });
		const y = platform({ id: "y", name: "平台乙" });
		const ambiguous = resolveArtexPlatform([x, y], { messageText: "平台甲和平台乙都要看" });
		expect(ambiguous).toMatchObject({ ok: false, code: "ambiguous" });
		expect(resolveArtexPlatform([A], { explicit: "不存在" })).toMatchObject({ ok: false, code: "not-found" });
	});
});
