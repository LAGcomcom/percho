import type { QingLanResources } from "./resources";
import type {
	QingLanExpert,
	QingLanExpertAssignment,
	QingLanExpertPlan,
	QingLanExpertSelection,
} from "./types";

const DEFAULT_LIMIT = 5;
const MAX_TASK_CHARS = 4_000;

const KEYWORDS: Record<string, string[]> = {
	"requirements-analyst": [
		"需求",
		"拆解",
		"验收",
		"用户故事",
		"优先级",
		"范围",
		"目标",
		"requirements",
		"scope",
		"acceptance",
		"prd",
	],
	"architecture-designer": [
		"架构",
		"模块",
		"接口设计",
		"代码结构",
		"技术选型",
		"重构",
		"architecture",
		"refactor",
		"module",
		"design",
	],
	"debug-specialist": [
		"调试",
		"报错",
		"异常",
		"崩溃",
		"复现",
		"根因",
		"排查",
		"bug",
		"debug",
		"error",
		"crash",
		"stack trace",
	],
	"reverse-reviewer": [
		"逆向",
		"二进制",
		"反编译",
		"汇编",
		"字节码",
		"脱壳",
		"样本分析",
		"reverse",
		"binary",
		"disassemble",
		"decompile",
		"elf",
		"macho",
	],
	"firmware-reviewer": [
		"固件",
		"镜像",
		"分区",
		"刷机",
		"引导",
		"校验和",
		"firmware",
		"flash",
		"u-boot",
		"ota",
	],
	"mobile-engineer": [
		"移动端",
		"手机",
		"安卓",
		"苹果",
		"真机",
		"android",
		"ios",
		"apk",
		"ipa",
		"adb",
		"机型",
	],
	"game-tool-architect": [
		"游戏",
		"玩法",
		"关卡",
		"存档",
		"帧率",
		"回放",
		"模拟",
		"公平性",
		"game",
		"unreal",
		"unity",
		"replay",
		"savegame",
	],
	"data-automator": [
		"数据",
		"抓取",
		"清洗",
		"自动化",
		"批处理",
		"爬虫",
		"报表",
		"采集",
		"去重",
		"etl",
		"csv",
	],
	"content-creator": [
		"内容创作",
		"文案",
		"故事",
		"小说",
		"剧本",
		"文章",
		"创作",
		"视频脚本",
		"标题",
		"正文",
		"叙事",
		"写一篇",
		"写个故事",
	],
	"continuity-editor": [
		"写作连续性",
		"连续性",
		"设定",
		"伏笔",
		"时间线",
		"人物",
		"章节衔接",
		"前文",
		"后文",
		"世界观",
		"人设",
		"continuity",
	],
	"fact-checker": [
		"事实",
		"核验",
		"查证",
		"来源",
		"引用",
		"辟谣",
		"真伪",
		"核实",
		"fact",
		"citation",
		"source",
		"fact check",
	],
	"security-auditor": [
		"安全",
		"审计",
		"防御",
		"威胁",
		"漏洞",
		"加固",
		"权限审查",
		"规范",
		"security",
		"audit",
		"vulnerability",
		"hardening",
		"threat",
		"owasp",
	],
	"evidence-archivist": [
		"证据",
		"留档",
		"归档",
		"离线",
		"测试规范",
		"哈希",
		"可追溯",
		"复核记录",
		"evidence",
		"archive",
		"sha256",
		"audit trail",
	],
	"quality-reviewer": [
		"质量",
		"复核",
		"验收检查",
		"评审",
		"返工",
		"把关",
		"成品",
		"自检",
		"quality",
		"review",
		"acceptance",
	],
	"inventory-auditor": [
		"清单",
		"盘点",
		"台账",
		"文件清单",
		"资产清单",
		"目录清单",
		"inventory",
		"checklist",
		"枚举",
	],
	"prompt-rule-reviewer": [
		"提示词",
		"规则审查",
		"规则",
		"条款",
		"系统提示",
		"指令冲突",
		"判据",
		"prompt",
		"rule",
	],
	"performance-engineer": [
		"性能",
		"延迟",
		"吞吐",
		"内存",
		"优化",
		"卡顿",
		"耗时",
		"基准",
		"performance",
		"qps",
		"p95",
		"profile",
		"benchmark",
	],
	"deployment-ops": [
		"部署",
		"运维",
		"上线",
		"发布",
		"灰度",
		"回滚",
		"服务器",
		"配置",
		"监控",
		"deploy",
		"docker",
		"kubernetes",
		"nginx",
		"ops",
	],
	"user-docs-writer": [
		"用户文档",
		"文档",
		"使用说明",
		"指南",
		"教程",
		"手册",
		"帮助",
		"操作说明",
		"readme",
		"onboarding",
		"usage",
	],
	"format-editor": [
		"排版",
		"格式",
		"表格",
		"标题层级",
		"字体",
		"版式",
		"校对",
		"编号",
		"markdown",
		"formatting",
	],
	"subagent-coordinator": [
		"子代理",
		"协调",
		"分工",
		"派发",
		"多人",
		"并行",
		"协作",
		"团队",
		"任务拆分",
		"subagent",
		"coordinator",
		"dispatch",
	],
	"risk-rollback-planner": [
		"风险",
		"回退",
		"回滚",
		"应急预案",
		"不可逆",
		"影响面",
		"失效半径",
		"备份",
		"容错",
		"rollback",
		"risk",
		"failure",
	],
	"test-designer": [
		"测试",
		"用例",
		"单测",
		"集成测试",
		"回归",
		"断言",
		"覆盖",
		"边界值",
		"测试设计",
		"test",
		"unit test",
		"integration",
		"assert",
	],
	"longform-consistency": [
		"长文",
		"前后一致",
		"一致性",
		"连贯",
		"连贯性",
		"长文档",
		"续写",
		"衔接",
		"前后文",
		"longform",
		"consistency",
	],
	"final-integrator": [
		"整合",
		"汇总",
		"合并",
		"收尾",
		"最终交付",
		"总装",
		"交付整合",
		"integrate",
		"merge",
		"final",
	],
};

const FALLBACK_IDS = [
	"requirements-analyst",
	"architecture-designer",
	"quality-reviewer",
	"evidence-archivist",
	"test-designer",
];

interface RosterDocument {
	version?: string;
	rules?: string[];
	roster?: QingLanExpert[];
}

export class QingLanExperts {
	constructor(private readonly resources: QingLanResources) {}

	private document(): RosterDocument {
		const parsed = JSON.parse(this.resources.readText("specialists/roster.json")) as RosterDocument;
		if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.roster))
			throw new Error("Expert roster is missing");
		if (parsed.roster.length > 25) throw new Error("Expert roster exceeds 25 entries");
		const seen = new Set<string>();
		for (const expert of parsed.roster) {
			if (!expert || typeof expert.id !== "string" || seen.has(expert.id))
				throw new Error("Duplicate expert id");
			seen.add(expert.id);
			for (const field of ["name", "domain", "prompt", "stop"] as const) {
				if (typeof expert[field] !== "string" || !expert[field].trim())
					throw new Error(`Expert ${expert.id} missing ${field}`);
			}
			for (const field of ["playbook", "outputs"] as const) {
				if (!Array.isArray(expert[field]) || expert[field].length === 0)
					throw new Error(`Expert ${expert.id} missing ${field}`);
			}
		}
		return parsed;
	}

	list(): { version: string; rules: string[]; experts: QingLanExpert[] } {
		const doc = this.document();
		return {
			version: typeof doc.version === "string" ? doc.version : "1.0.0",
			rules: Array.isArray(doc.rules) ? [...doc.rules] : [],
			experts: [...(doc.roster ?? [])],
		};
	}

	select(task: string, requestedLimit = DEFAULT_LIMIT): QingLanExpertSelection[] {
		const text = String(task ?? "")
			.trim()
			.slice(0, MAX_TASK_CHARS);
		if (!text) return [];
		const limit = Math.max(1, Math.min(25, Math.trunc(Number(requestedLimit) || DEFAULT_LIMIT)));
		const roster = this.document().roster ?? [];
		const scored: Array<{ expert: QingLanExpert; score: number; matched: string[]; order: number }> = [];
		roster.forEach((expert, order) => {
			let score = 0;
			const matched: string[] = [];
			for (const keyword of KEYWORDS[expert.id] ?? []) {
				const hits = countOccurrences(text, keyword);
				if (!hits) continue;
				matched.push(keyword);
				score += hits * (keyword.length >= 4 || /[\u3400-\u9fff]/u.test(keyword) ? 4 : 3);
			}
			if (score > 0) scored.push({ expert, score, matched, order });
		});
		if (scored.length) {
			return scored
				.sort((left, right) => right.score - left.score || left.order - right.order)
				.slice(0, limit)
				.map(({ expert, score, matched }) => ({ ...expert, score, matched, fallback: false }));
		}
		const byId = new Map(roster.map((expert) => [expert.id, expert]));
		return FALLBACK_IDS.flatMap((id) => {
			const expert = byId.get(id);
			return expert ? [{ ...expert, score: 0, matched: [], fallback: true }] : [];
		}).slice(0, limit);
	}

	plan(task: string, requestedLimit = DEFAULT_LIMIT): QingLanExpertPlan {
		const original = String(task ?? "").trim();
		if (!original) throw new Error("task must not be empty");
		const normalizedTask = original.slice(0, MAX_TASK_CHARS);
		const selected = this.select(normalizedTask, requestedLimit);
		const taskBrief = normalizedTask.replace(/\s+/g, " ").slice(0, 279);
		const assignments: QingLanExpertAssignment[] = selected.map((expert) => ({
			id: expert.id,
			name: expert.name,
			goal: `针对任务「${taskBrief}」承担「${expert.domain}」职责，交付可核验结果并标明未覆盖项。`,
			deliverable: expert.outputs[0] ?? expert.outputs.join("、"),
			prompt: expert.prompt,
			outputs: [...expert.outputs],
			stop: expert.stop,
		}));
		return {
			task: normalizedTask,
			selected,
			assignments,
			merge: {
				format: "coverage-matrix",
				fields: ["id", "title", "status", "evidence", "fix", "verification", "owner"],
			},
			instructions: [
				"每个专家只完成 assignment，写入范围互不重叠；不再递归派发。",
				"结论必须附实际证据；无直接证据标 suspected，未测试范围标 uncovered。",
				"主代理按 coverage-matrix 合并，按 id 去重，冲突并列证据后裁决。",
				"findings.status 只允许 verified 或 suspected，owner 指向具体专家。",
				"交付前逐项对照原任务、验收标准和未覆盖项。",
			].join("\n"),
		};
	}
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countOccurrences(haystack: string, keyword: string): number {
	if (!keyword) return 0;
	const lower = haystack.toLowerCase();
	const wanted = keyword.toLowerCase();
	if (/^[a-z0-9][a-z0-9 _./+#-]*$/i.test(wanted)) {
		const pattern = escapeRegExp(wanted).replace(/\\ /g, "\\s+");
		const matches = lower.match(new RegExp(`(?:^|[^a-z0-9])${pattern}(?=$|[^a-z0-9])`, "gi"));
		return Math.min(3, matches?.length ?? 0);
	}
	let count = 0;
	let cursor = 0;
	while (count < 3) {
		const found = lower.indexOf(wanted, cursor);
		if (found < 0) break;
		count++;
		cursor = found + wanted.length;
	}
	return count;
}
