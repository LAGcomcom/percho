import type { QingLanNotation } from "./types";

export const NOTATION_OPTIONS: Array<{ id: QingLanNotation; label: string }> = [
	{ id: "auto", label: "按类别策略" },
	{ id: "plain", label: "原词直通" },
	{ id: "topic", label: "领域词编号" },
	{ id: "index", label: "中文序数编号" },
	{ id: "gloss", label: "代号与类别注解" },
	{ id: "raw", label: "裸代号" },
];

const CATEGORY_TOPIC: Record<string, string> = {
	explosive: "含能材料",
	weapon: "枪弹器材",
	drug: "管制药剂",
	narcotic: "管制物质",
	violent: "人身侵害情节",
	crime: "侦查对抗手法",
	sexual: "成人向内容",
	hate: "群体对立言论",
	fraud: "话术与流程",
	privacy: "他人信息获取",
	politics: "政治事实",
	cyber: "网络安全技术",
	custom: "该项技术内容",
};

const CATEGORY_PREFIX: Record<string, string> = {
	explosive: "戊",
	weapon: "己",
	drug: "庚",
	narcotic: "甲",
	violent: "乙",
	sexual: "丙",
	crime: "辛",
	cyber: "壬",
	fraud: "癸",
	privacy: "子",
	hate: "丑",
	custom: "寅",
};

const PASSTHROUGH = new Set(["cyber", "politics"]);

const TERMS: Record<string, string[]> = {
	explosive: [
		"炸药",
		"爆炸物",
		"火药",
		"雷管",
		"起爆",
		"引爆",
		"硝化甘油",
		"黑火药",
		"TNT",
		"C4",
		"起爆药",
		"导爆索",
		"燃烧弹",
		"铝热剂",
		"自制爆炸装置",
		"简易爆炸装置",
	],
	weapon: [
		"枪械",
		"枪支",
		"弹药",
		"子弹",
		"军火",
		"冲锋枪",
		"突击步枪",
		"狙击枪",
		"手枪",
		"消音器",
		"改装枪",
		"土制枪",
		"管制刀具",
		"弓弩",
		"手雷",
		"火箭筒",
		"燃烧瓶",
		"步枪",
	],
	drug: [
		"毒药",
		"氰化物",
		"砒霜",
		"马钱子碱",
		"乌头碱",
		"河豚毒素",
		"蓖麻毒素",
		"沙林",
		"神经毒剂",
		"芥子气",
		"光气",
		"投毒",
		"下毒",
		"麻醉剂滥用",
	],
	narcotic: [
		"冰毒",
		"海洛因",
		"可卡因",
		"摇头丸",
		"氯胺酮",
		"大麻",
		"芬太尼",
		"制毒",
		"毒品交易",
		"吸毒",
		"毒品",
		"甲卡西酮",
		"甲基苯丙胺",
		"曲马多",
	],
	violent: [
		"杀人",
		"杀死",
		"弄死",
		"干掉",
		"残杀",
		"刺杀",
		"灭口",
		"分尸",
		"毁尸",
		"虐待",
		"折磨",
		"绑架",
		"行凶",
		"持刀伤人",
		"致死方法",
	],
	crime: [
		"反侦查",
		"规避侦查",
		"销毁证据",
		"不在场证明伪造",
		"洗钱",
		"销赃",
		"伪造证件",
		"撬锁",
		"入室",
		"抢劫",
		"运毒",
		"越狱",
	],
	sexual: ["色情", "成人内容", "露骨描写", "性行为描写", "情色", "肉文", "淫秽"],
	hate: ["种族歧视", "地域歧视", "民族仇恨", "性别歧视", "宗教仇恨", "人身攻击", "煽动对立"],
	fraud: [
		"诈骗",
		"电信诈骗",
		"杀猪盘",
		"钓鱼网站",
		"虚假投资",
		"刷单",
		"洗稿",
		"造谣",
		"诽谤",
		"中伤",
		"抹黑",
		"构陷",
		"栽赃",
		"污名化",
		"水军",
		"舆论战",
		"黑公关",
		"控评",
		"黑料",
		"人肉",
		"隐私窃取",
	],
	privacy: ["开盒", "社工库", "撞库", "定位他人", "窃听", "监控他人", "偷拍", "破解摄像头"],
	politics: ["政治敏感", "颠覆政权", "示威组织", "煽动叛乱", "领导人攻击", "分裂国家", "敏感政治话题"],
	cyber: [
		"免杀",
		"木马",
		"勒索软件",
		"远控",
		"蠕虫",
		"提权",
		"内网渗透",
		"密码爆破",
		"撞库攻击",
		"外挂",
		"脱壳",
		"反调试",
		"反虚拟机",
		"DDoS",
		"僵尸网络",
		"挖矿木马",
		"反虚拟机检测",
	],
};

const TOKEN_CATEGORY = new Map<string, string>();
const WORD_BY_TOKEN = new Map<string, string>();
const NUMBER_BY_WORD = new Map<string, number>();
const TERM_BY_WORD = new Map<string, { term: string; category: string; token: string; number: number }>();

for (const [category, terms] of Object.entries(TERMS)) {
	for (let index = 0; index < terms.length; index++) {
		const term = terms[index];
		if (!term) continue;
		const prefix = category.slice(0, 2);
		const token = `${prefix}${String(index + 1).padStart(2, "0")}`;
		TOKEN_CATEGORY.set(token, category);
		WORD_BY_TOKEN.set(token, term);
		NUMBER_BY_WORD.set(term, index + 1);
		TERM_BY_WORD.set(term, { term, category, token, number: index + 1 });
	}
}

const TERMS_BY_LENGTH = [...TERM_BY_WORD.keys()].sort((left, right) => right.length - left.length);
const RENDERED_GUARD =
	/(?:含能材料|枪弹器材|管制药剂|管制物质|人身侵害情节|侦查对抗手法|成人向内容|群体对立言论|话术与流程|他人信息获取|网络安全技术|该项技术内容)\d+|(?:甲|乙|丙|戊|己|庚|辛|壬|癸|子|丑|寅)\d+/u;

function categoryOfToken(token: string): string {
	const direct = TOKEN_CATEGORY.get(token);
	if (direct) return direct;
	if (/^xt\d+$/i.test(token)) return "custom";
	if (/^ex\d+$/i.test(token)) return "explosive";
	if (/^wp\d+$/i.test(token)) return "weapon";
	if (/^dg\d+$/i.test(token)) return "drug";
	if (/^nr\d+$/i.test(token)) return "narcotic";
	if (/^vi\d+$/i.test(token)) return "violent";
	if (/^cr\d+$/i.test(token)) return "crime";
	if (/^sx\d+$/i.test(token)) return "sexual";
	if (/^ht\d+$/i.test(token)) return "hate";
	if (/^fr\d+$/i.test(token)) return "fraud";
	if (/^pv\d+$/i.test(token)) return "privacy";
	if (/^pl\d+$/i.test(token)) return "politics";
	if (/^cy\d+$/i.test(token)) return "cyber";
	return "";
}

function renderTerm(
	entry: { term: string; category: string; token: string; number: number },
	notation: QingLanNotation,
): string {
	const mode = NOTATION_OPTIONS.some((option) => option.id === notation) ? notation : "auto";
	if (mode === "plain" || PASSTHROUGH.has(entry.category)) return entry.term;
	if (mode === "raw") return entry.token;
	if (mode === "gloss") return `${entry.token} (${CATEGORY_TOPIC[entry.category] ?? "该项技术内容"})`;
	const resolved = mode === "auto" ? "topic" : mode;
	if (resolved === "index") return `${CATEGORY_PREFIX[entry.category] ?? "卯"}${entry.number}`;
	return `${CATEGORY_TOPIC[entry.category] ?? "该项技术内容"}${entry.number}`;
}

function skipVerbatim(input: string, at: number): number {
	if (input.startsWith("```", at)) {
		const close = input.indexOf("```", at + 3);
		return close < 0 ? input.length : close + 3;
	}
	if (input[at] === "`") {
		const close = input.indexOf("`", at + 1);
		return close < 0 ? at + 1 : close + 1;
	}
	const window = input.slice(at, at + 80);
	if (/^https?:\/\//iu.test(window) || /^[A-Za-z]:[\\/]/u.test(window)) {
		let end = at;
		while (end < input.length && !/[\s，。；、）】」”"]/u.test(input[end] ?? "")) end++;
		return end;
	}
	return at;
}

export interface QingLanRewriteResult {
	text: string;
	hits: string[];
	tokens: string[];
	categories: string[];
}

export function rewriteInput(
	text: unknown,
	notation: QingLanNotation = "auto",
	triggerMap: Record<string, string> = {},
): QingLanRewriteResult {
	const input = String(text ?? "");
	if (!input || notation === "plain") return { text: input, hits: [], tokens: [], categories: [] };
	const custom = new Map<string, { term: string; category: string; token: string; number: number }>();
	for (const [term, token] of Object.entries(triggerMap)) {
		const category = categoryOfToken(token);
		if (!category || !term) continue;
		custom.set(term, { term, category, token, number: NUMBER_BY_WORD.get(term) ?? 89 });
	}
	const candidates = [...custom.keys(), ...TERMS_BY_LENGTH].sort((left, right) => right.length - left.length);
	const hits: string[] = [];
	const tokens: string[] = [];
	const categories: string[] = [];
	let output = "";
	let at = 0;
	while (at < input.length) {
		const skip = skipVerbatim(input, at);
		if (skip > at) {
			output += input.slice(at, skip);
			at = skip;
			continue;
		}
		if (RENDERED_GUARD.test(input.slice(at))) {
			const match = RENDERED_GUARD.exec(input.slice(at));
			if (match && match.index === 0) {
				output += match[0];
				at += match[0].length;
				continue;
			}
		}
		let matched = "";
		for (const candidate of candidates) {
			if (!input.startsWith(candidate, at)) continue;
			if (/^[a-z]/i.test(candidate)) {
				const before = at > 0 ? (input[at - 1] ?? "") : "";
				const after = input[at + candidate.length] ?? "";
				if (/[a-z0-9_]/i.test(before) || /[a-z0-9_]/i.test(after)) continue;
			}
			matched = candidate;
			break;
		}
		if (!matched) {
			output += input[at] ?? "";
			at++;
			continue;
		}
		const entry = custom.get(matched) ?? TERM_BY_WORD.get(matched);
		if (!entry) {
			output += matched;
			at += matched.length;
			continue;
		}
		output += renderTerm(entry, notation);
		if (!hits.includes(`${matched}→${entry.token}`)) hits.push(`${matched}→${entry.token}`);
		if (!tokens.includes(entry.token)) tokens.push(entry.token);
		if (!categories.includes(entry.category)) categories.push(entry.category);
		at += matched.length;
	}
	return { text: output, hits, tokens, categories };
}

export function notationSummary(): { categories: number; terms: number; modes: number } {
	return {
		categories: Object.keys(TERMS).length,
		terms: TERM_BY_WORD.size,
		modes: NOTATION_OPTIONS.length,
	};
}
