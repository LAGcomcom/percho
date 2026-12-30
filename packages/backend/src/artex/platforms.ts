/**
 * ARTEX 平台运行时定义与平台解析：
 * 用户在消息里写 `@平台名`、直接写平台名，或在工具参数里指定 platform 时，
 * 由这里解析到唯一启用的平台；多个平台且无法确定时返回候选列表供模型反问用户。
 */

export interface ArtexPlatformRuntime {
	id: string;
	name: string;
	baseUrl: string;
	group?: string;
	tags: string[];
	enabled: boolean;
	/** 运行期解密后的 agent.token（只进主进程/后端内存，不进渲染端或工具结果） */
	token: string;
}

export interface ArtexPlatformProvider {
	list(): Promise<ArtexPlatformRuntime[]> | ArtexPlatformRuntime[];
}

export interface ArtexPlatformCandidate {
	id: string;
	name: string;
	baseUrl: string;
	group?: string;
	enabled: boolean;
}

export type ArtexPlatformResolution =
	| { ok: true; platform: ArtexPlatformRuntime; via: "explicit" | "mention" | "single" }
	| {
			ok: false;
			code: "none" | "not-found" | "disabled" | "ambiguous";
			error: string;
			candidates: ArtexPlatformCandidate[];
			/** 多个平台名同时出现且长度相同、无法取最长匹配时列出 */
			ambiguous?: string[];
	  };

function candidate(platform: ArtexPlatformRuntime): ArtexPlatformCandidate {
	return {
		id: platform.id,
		name: platform.name,
		baseUrl: platform.baseUrl,
		...(platform.group ? { group: platform.group } : {}),
		enabled: platform.enabled,
	};
}

function listCandidates(platforms: ArtexPlatformRuntime[]): string[] {
	if (!platforms.length) return [];
	return platforms.map(
		(platform) =>
			`- ${platform.name}${platform.group ? `（分组：${platform.group}）` : ""} · ${platform.baseUrl}${platform.enabled ? "" : " [已停用]"}`,
	);
}

function matchByNameOrId(platforms: ArtexPlatformRuntime[], raw: string): ArtexPlatformRuntime | undefined {
	const trimmed = raw
		.trim()
		.replace(/^@+/u, "")
		.replace(/^"(.*)"$/u, "$1")
		.trim();
	if (!trimmed) return undefined;
	const lower = trimmed.toLowerCase();
	return platforms.find((platform) => platform.id === trimmed || platform.name.toLowerCase() === lower);
}

/** 在消息文本里找被提到的平台（@名字 或 自然语言里的平台名）；多个取最长名，等长则歧义。 */
export function matchMentionedArtexPlatform(
	platforms: ArtexPlatformRuntime[],
	messageText: string,
):
	| { kind: "none" }
	| { kind: "found"; platform: ArtexPlatformRuntime }
	| { kind: "ambiguous"; matches: ArtexPlatformRuntime[] } {
	const text = messageText.toLowerCase();
	if (!text.trim()) return { kind: "none" };
	const hits = platforms.filter((platform) => {
		const name = platform.name.trim().toLowerCase();
		if (!name) return false;
		if (text.includes(`@${name}`)) return true;
		// 太短的名字只接受 @ 显式提及，避免自然语言误命中
		if (name.length < 2) return false;
		return text.includes(name);
	});
	if (hits.length === 0) return { kind: "none" };
	const max = Math.max(...hits.map((platform) => platform.name.length));
	const longest = hits.filter((platform) => platform.name.length === max);
	if (longest.length === 1) return { kind: "found", platform: longest[0]! };
	return { kind: "ambiguous", matches: longest };
}

export function resolveArtexPlatform(
	platforms: ArtexPlatformRuntime[],
	input: { explicit?: string; messageText?: string },
): ArtexPlatformResolution {
	const candidates = platforms.map(candidate);
	const enabled = platforms.filter((platform) => platform.enabled);
	const explicit = input.explicit?.trim();
	if (explicit) {
		const found = matchByNameOrId(platforms, explicit);
		if (!found) {
			return {
				ok: false,
				code: "not-found",
				error: `找不到 ARTEX 平台「${explicit}」。可用平台：\n${listCandidates(enabled).join("\n") || "（无）"}`,
				candidates,
			};
		}
		if (!found.enabled) {
			return {
				ok: false,
				code: "disabled",
				error: `ARTEX 平台「${found.name}」已停用，请在 ARTEX 管理页启用后再试。`,
				candidates,
			};
		}
		return { ok: true, platform: found, via: "explicit" };
	}
	const mentioned = matchMentionedArtexPlatform(enabled, input.messageText ?? "");
	if (mentioned.kind === "found") return { ok: true, platform: mentioned.platform, via: "mention" };
	if (mentioned.kind === "ambiguous") {
		return {
			ok: false,
			code: "ambiguous",
			error: `消息里同时出现多个 ARTEX 平台名（${mentioned.matches.map((platform) => platform.name).join("、")}），无法确定要操作哪一个。请用 @平台名 明确指定一个。`,
			candidates,
			ambiguous: mentioned.matches.map((platform) => platform.name),
		};
	}
	if (enabled.length === 1) return { ok: true, platform: enabled[0]!, via: "single" };
	if (enabled.length === 0) {
		return {
			ok: false,
			code: "none",
			error: "尚未配置已启用的 ARTEX 平台。请先在左侧栏的 ARTEX 管理页添加平台并填写令牌。",
			candidates,
		};
	}
	return {
		ok: false,
		code: "ambiguous",
		error: `当前有 ${enabled.length} 个已启用的 ARTEX 平台，消息里没有指定要操作哪一个。请询问用户，或在消息中用 @平台名 指定。可用平台：\n${listCandidates(enabled).join("\n")}`,
		candidates,
	};
}
