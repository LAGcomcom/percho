import type {
	QingLanExpert,
	QingLanKnowledgeTopic,
	QingLanSkill,
} from "@percho/shared";
import { memo, useEffect, useRef, useState } from "react";
import { useT } from "../../i18n";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Switch } from "../ui/Switch";
import type {
	QingLanKnowledgeSearchResult,
	QingLanRewindPlan,
	QingLanStatusView,
} from "./types";
import {
	AREA_CLASS,
	ActionBar,
	DataList,
	EmptyState,
	INPUT_CLASS,
	Notice,
	PageSection,
	Rule,
	formatDateTime,
	messageOf,
	record,
	type RunAction,
} from "./shared";

const MAX_ZIP_BYTES = 12 * 1024 * 1024;

type PendingConfirm = { kind: "delete"; name: string } | { kind: "rewind" } | null;

function pickArray<T>(value: unknown, key: string, guard: (item: unknown) => item is T): T[] {
 if (record(value)) {
  const candidate = value[key];
  if (Array.isArray(candidate)) return candidate.filter(guard);
 }
 return [];
}

function hasKnowledgeFields(item: unknown): item is QingLanKnowledgeTopic {
	return record(item) && typeof item.id === "string" && typeof item.title === "string";
}

function hasExpertFields(item: unknown): item is QingLanExpert {
	return (
		record(item) &&
		typeof item.id === "string" &&
		typeof item.name === "string" &&
		typeof item.domain === "string"
	);
}

function hasSkillFields(item: unknown): item is QingLanSkill {
	return (
		record(item) &&
		typeof item.name === "string" &&
		typeof item.description === "string" &&
		typeof item.enabled === "boolean"
	);
}

function topicsFrom(value: unknown): QingLanKnowledgeTopic[] {
	if (Array.isArray(value)) return value.filter(hasKnowledgeFields);
	return pickArray(value, "topics", hasKnowledgeFields);
}

function expertsFrom(value: unknown): QingLanExpert[] {
	if (Array.isArray(value)) return value.filter(hasExpertFields);
	return pickArray(value, "experts", hasExpertFields);
}

function skillsFrom(value: unknown): QingLanSkill[] {
	if (Array.isArray(value)) return value.filter(hasSkillFields);
	return pickArray(value, "skills", hasSkillFields);
}

function topicFrom(value: unknown, fallback: QingLanKnowledgeTopic): QingLanKnowledgeTopic {
	const source = record(value) && record(value.topic) ? value.topic : value;
	if (!record(source)) return fallback;
	return {
		...fallback,
		...(typeof source.id === "string" ? { id: source.id } : {}),
		...(typeof source.title === "string" ? { title: source.title } : {}),
		...(typeof source.summary === "string" ? { summary: source.summary } : {}),
		...(typeof source.file === "string" ? { file: source.file } : {}),
		...(typeof source.content === "string" ? { content: source.content } : {}),
		...(typeof source.chars === "number" ? { chars: source.chars } : {}),
		...(typeof source.truncated === "boolean" ? { truncated: source.truncated } : {}),
	};
}

function searchResultsFrom(value: unknown): QingLanKnowledgeSearchResult[] {
 const arr = Array.isArray(value) ? value : record(value) && Array.isArray(value.results) ? value.results : [];
 return arr.flatMap((item) => {
  if (!record(item) || typeof item.id !== "string") return [];
  return [{
   id: item.id,
   title: typeof item.title === "string" ? item.title : item.id,
   snippet: typeof item.snippet === "string" ? item.snippet : "",
  }];
 });
}

function rewindPlanFrom(value: unknown): QingLanRewindPlan | null {
	const source = record(value) && record(value.plan) ? value.plan : value;
	if (!record(source)) return null;
	return {
		canApply: typeof source.canApply === "boolean" ? source.canApply : true,
		...(typeof source.session === "string" ? { session: source.session } : {}),
		...(typeof source.turn === "string" ? { turn: source.turn } : {}),
		text: typeof source.text === "string" ? source.text : "",
	};
}

async function zipToBase64(file: File): Promise<string> {
	if (typeof FileReader !== "function") throw new Error("当前环境不支持 FileReader");
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const value = typeof reader.result === "string" ? reader.result : "";
			const comma = value.indexOf(",");
			resolve(comma >= 0 ? value.slice(comma + 1) : value);
		};
		reader.onerror = () => reject(reader.error ?? new Error("读取 ZIP 失败"));
		reader.readAsDataURL(file);
	});
}

export const CapabilitiesTab = memo(function CapabilitiesTab({
	status,
	runAction,
}: {
	status: QingLanStatusView;
	runAction: RunAction;
}) {
	const t = useT();
	const baseline = status.capabilityBaseline;
	const [topics, setTopics] = useState<QingLanKnowledgeTopic[]>(baseline?.knowledge ?? []);
	const [experts, setExperts] = useState<QingLanExpert[]>(baseline?.experts ?? []);
	const [skills, setSkills] = useState<QingLanSkill[]>(baseline?.skills ?? []);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState("");
	const [query, setQuery] = useState("");
	const [searchResults, setSearchResults] = useState<QingLanKnowledgeSearchResult[]>([]);
	const [selectedTopic, setSelectedTopic] = useState<QingLanKnowledgeTopic | null>(null);
	const [task, setTask] = useState("");
	const [plan, setPlan] = useState<unknown>(null);
	const [busy, setBusy] = useState("");
	const [skillNotice, setSkillNotice] = useState("");
	const [session, setSession] = useState("");
	const [rewindPlan, setRewindPlan] = useState<QingLanRewindPlan | null>(null);
	const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm>(null);
	const fileRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		let cancelled = false;
		const load = async () => {
			setLoading(true);
			setLoadError("");
			const [nextTopics, nextExperts, nextSkills] = await Promise.allSettled([
				runAction("knowledge-list"),
				runAction("experts-list"),
				runAction("skills-state"),
			]);
			if (cancelled) return;
			const failures: string[] = [];
			if (nextTopics.status === "fulfilled") setTopics(topicsFrom(nextTopics.value));
			else failures.push(`知识库：${messageOf(nextTopics.reason)}`);
			if (nextExperts.status === "fulfilled") setExperts(expertsFrom(nextExperts.value));
			else failures.push(`专家编队：${messageOf(nextExperts.reason)}`);
			if (nextSkills.status === "fulfilled") setSkills(skillsFrom(nextSkills.value));
			else failures.push(`技能库：${messageOf(nextSkills.reason)}`);
			setLoadError(failures.join("；"));
			setLoading(false);
		};
		void load();
		return () => {
			cancelled = true;
		};
	}, [runAction]);

	const readTopic = async (topic: QingLanKnowledgeTopic) => {
		setBusy("knowledge-read");
		setLoadError("");
		try {
			const value = await runAction("knowledge-read", { topic: topic.id });
			setSelectedTopic(topicFrom(value, topic));
		} catch (error) {
			setLoadError(messageOf(error));
		} finally {
			setBusy("");
		}
	};

	const search = async () => {
		const value = query.trim();
		if (!value) {
			setSearchResults([]);
			return;
		}
		setBusy("knowledge-search");
		setLoadError("");
		try {
			setSearchResults(searchResultsFrom(await runAction("knowledge-search", { query: value, limit: 5 })));
		} catch (error) {
			setLoadError(messageOf(error));
		} finally {
			setBusy("");
		}
	};

	const makePlan = async () => {
		const value = task.trim();
		if (!value) return;
		setBusy("experts-plan");
		setLoadError("");
		try {
			setPlan(await runAction("experts-plan", { task: value, limit: 5 }));
		} catch (error) {
			setLoadError(messageOf(error));
		} finally {
			setBusy("");
		}
	};

	const toggleSkill = async (skill: QingLanSkill, enabled: boolean) => {
		setBusy(`skill-toggle:${skill.name}`);
		setSkillNotice("");
		try {
			const result = await runAction("skills-toggle", { name: skill.name, enabled });
			const next = skillsFrom(result);
			setSkills(next.length > 0 ? next : skills.map((item) => (item.name === skill.name ? { ...item, enabled } : item)));
		} catch (error) {
			setSkillNotice(messageOf(error));
		} finally {
			setBusy("");
		}
	};

	const importZip = async (file: File | undefined) => {
		if (!file) return;
		setSkillNotice("");
		if (file.size > MAX_ZIP_BYTES) {
			setSkillNotice("ZIP 超过 12 MiB 上限，已拒绝导入。");
			return;
		}
		setBusy("skills-import");
		try {
			const dataBase64 = await zipToBase64(file);
			const result = await runAction("skills-import", { filename: file.name, dataBase64 });
			setSkills(skillsFrom(result));
		} catch (error) {
			setSkillNotice(messageOf(error));
		} finally {
			setBusy("");
			if (fileRef.current) fileRef.current.value = "";
		}
	};

	const analyzeRewind = async () => {
		if (!session.trim()) return;
		setBusy("rewind-analyze");
		setLoadError("");
		try {
			setRewindPlan(rewindPlanFrom(await runAction("rewind-analyze", { session: session.trim() })));
		} catch (error) {
			setLoadError(messageOf(error));
		} finally {
			setBusy("");
		}
	};

	const executeConfirmed = async () => {
		const pending = pendingConfirm;
		setPendingConfirm(null);
		if (!pending) return;
		if (pending.kind === "delete") {
			setBusy(`skills-remove:${pending.name}`);
			setSkillNotice("");
			try {
				setSkills(skillsFrom(await runAction("skills-remove", { name: pending.name })));
			} catch (error) {
				setSkillNotice(messageOf(error));
			} finally {
				setBusy("");
			}
			return;
		}
		if (!session.trim()) return;
		setBusy("rewind-apply");
		setLoadError("");
		try {
			const result = await runAction("rewind-apply", {
				session: session.trim(),
				confirm: true,
				includeSubagents: false,
			});
			const next = rewindPlanFrom(result);
			if (next) setRewindPlan(next);
			else if (record(result) && typeof result.text === "string")
				setRewindPlan({ canApply: false, turn: "已撤回", text: result.text });
		} catch (error) {
			setLoadError(messageOf(error));
		} finally {
			setBusy("");
		}
	};

	const planObject = record(plan) && record(plan.plan) ? plan.plan : record(plan) ? plan : null;
	const planItems = planObject && Array.isArray(planObject.items) ? planObject.items : [];
	const confirmDescription =
		pendingConfirm?.kind === "delete"
			? `删除技能“${pendingConfirm.name}”后无法从当前环境恢复。`
			: "撤回最近一轮会修改当前会话的可继续状态。";

	return (
		<div>
			<PageSection
				title="知识库"
				description="按主题读取当前执行环境中的 QingLan 知识包。"
			>
				<div className="flex flex-wrap gap-2">
					<input
						aria-label="搜索知识库"
						className={`${INPUT_CLASS} min-w-40 flex-1`}
						placeholder="搜索主题与正文"
						value={query}
						onChange={(event) => setQuery(event.currentTarget.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") void search();
						}}
					/>
					<Button size="sm" disabled={busy === "knowledge-search" || !query.trim()} onClick={() => void search()}>
						搜索
					</Button>
				</div>
				<div className="mt-3 flex flex-wrap gap-x-3 gap-y-1">
					{topics.length === 0 && !loading ? (
						<p className="py-3 text-ui-11 text-ink-faint">当前知识库为空。</p>
					) : (
						topics.map((topic) => (
							<button
								key={topic.id}
								type="button"
								className="rounded-lg px-2 py-1 text-left text-ui-12 text-ink-dim transition-colors hover:bg-hover hover:text-ink"
								onClick={() => void readTopic(topic)}
							>
								{topic.title}
								<span className="ml-1 text-ui-10 text-ink-faint">{topic.id}</span>
							</button>
						))
					)}
				</div>
				{searchResults.length > 0 && (
					<div className="mt-3 space-y-1 rounded-lg bg-hover p-3">
						{searchResults.map((result) => (
							<button
								key={result.id}
								type="button"
								className="block w-full rounded px-1 py-1 text-left text-ui-11 text-ink-dim hover:bg-surface hover:text-ink"
								onClick={() => {
									const topic = topics.find((item) => item.id === result.id);
									if (topic) void readTopic(topic);
								}}
							>
								<span className="font-medium text-ink-2">{result.title}</span>
								<span className="ml-2 font-mono text-ui-10 text-ink-faint">{result.id}</span>
								{result.snippet && <span className="mt-1 block leading-relaxed">{result.snippet}</span>}
							</button>
						))}
					</div>
				)}
				{selectedTopic && (
					<div className="mt-3">
						<DataList
							items={[
								{ label: "主题", value: selectedTopic.title },
								{ label: "字符数", value: selectedTopic.chars ?? "—" },
								{ label: "来源", value: selectedTopic.file ?? "—" },
								{ label: "截断", value: selectedTopic.truncated ? "是" : "否" },
							]}
						/>
						<pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-hover p-3 font-mono text-ui-11 leading-relaxed text-ink-2">
							{selectedTopic.content ?? selectedTopic.summary}
						</pre>
					</div>
				)}
			</PageSection>
			<Rule />
			<PageSection title={`专家编队 · ${experts.length}`}>
				{experts.length === 0 ? (
					<EmptyState>当前环境没有可读取的专家条目。</EmptyState>
				) : (
					<ul className="grid min-w-0 grid-cols-1 gap-x-6 md:grid-cols-2">
						{experts.map((expert, index) => (
							<li key={expert.id} className="flex min-w-0 items-start gap-3 py-1.5 text-ui-11">
								<span className="w-6 shrink-0 text-right font-mono text-ui-10 text-ink-faint">{index + 1}</span>
								<span className="min-w-0">
									<span className="font-medium text-ink">{expert.name}</span>
									<span className="ml-2 text-ink-faint">{expert.domain}</span>
								</span>
							</li>
						))}
					</ul>
				)}
				<textarea
					aria-label="专家任务"
					className={`${AREA_CLASS} mt-3`}
					placeholder="描述需要拆分的任务"
					value={task}
					onChange={(event) => setTask(event.currentTarget.value)}
				/>
				<ActionBar>
					<Button variant="primary" size="sm" disabled={!task.trim() || busy === "experts-plan"} onClick={() => void makePlan()}>
						{busy === "experts-plan" ? "编排中" : "生成分工计划"}
					</Button>
				</ActionBar>
				{plan !== null && (
					<div className="mt-3 rounded-lg bg-hover p-3">
						{planItems.length > 0 ? (
							<ul className="space-y-2">
								{planItems.map((item, index) => {
									const itemRecord = record(item) ? item : {};
									const expert = record(itemRecord.expert) ? itemRecord.expert : {};
									const name = typeof expert.name === "string" ? expert.name : `专家 ${index + 1}`;
									const domain = typeof expert.domain === "string" ? expert.domain : "";
									const score = typeof itemRecord.score === "number" ? itemRecord.score : undefined;
									return (
										<li key={`${name}:${index}`} className="text-ui-11 text-ink-dim">
											<span className="font-medium text-ink">{name}</span>
											{domain && <span className="ml-2 text-ink-faint">{domain}</span>}
											{score !== undefined && <span className="ml-2 font-mono text-ui-10">score {score}</span>}
										</li>
									);
								})}
							</ul>
						) : (
							<pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-11 text-ink-dim">
								{JSON.stringify(plan, null, 2)}
							</pre>
						)}
					</div>
				)}
			</PageSection>
			<Rule />
			<PageSection title={`技能库 · ${skills.length}`}>
				{skills.length === 0 ? (
					<EmptyState>暂无技能。内置包或导入的 ZIP 会显示在这里。</EmptyState>
				) : (
					<ul className="space-y-1">
						{skills.map((skill) => (
							<li key={skill.name} className="flex min-w-0 items-center gap-3 py-1.5">
								<span className="min-w-0 flex-1">
									<span className="block truncate text-ui-12 text-ink">{skill.name}</span>
									<span className="block truncate text-ui-10 text-ink-faint">
										{skill.source === "builtin" ? "内置" : "导入"} · {skill.description}
									</span>
								</span>
								<Switch
									aria-label={`启用技能 ${skill.name}`}
									checked={skill.enabled}
									disabled={!!busy}
									onCheckedChange={(enabled) => void toggleSkill(skill, enabled)}
								/>
								{skill.source === "imported" && (
									<Button size="sm" tone="danger" disabled={!!busy} onClick={() => setPendingConfirm({ kind: "delete", name: skill.name })}>
										删除
									</Button>
								)}
							</li>
						))}
					</ul>
				)}
				<input
					ref={fileRef}
					type="file"
					accept=".zip,application/zip"
					aria-label="导入技能 ZIP"
					className="hidden"
					onChange={(event) => void importZip(event.currentTarget.files?.[0])}
				/>
				<ActionBar>
					<Button size="sm" disabled={!!busy} onClick={() => fileRef.current?.click()}>
						导入 ZIP
					</Button>
					<span className="text-ui-10 text-ink-faint">上限 {MAX_ZIP_BYTES / 1024 / 1024} MiB</span>
				</ActionBar>
				{skillNotice && <Notice tone={skillNotice.includes("失败") || skillNotice.includes("超过") ? "error" : "info"}>{skillNotice}</Notice>}
			</PageSection>
			<Rule />
			<PageSection
				title="撤回分析"
				description="只处理当前执行环境中的指定会话；应用前会再次确认。"
			>
				<div className="flex flex-wrap gap-2">
					<input
						aria-label="撤回会话 ID"
						className={`${INPUT_CLASS} min-w-48 flex-1 font-mono`}
						value={session}
						placeholder="会话 ID"
						onChange={(event) => setSession(event.currentTarget.value)}
					/>
					<Button size="sm" disabled={!session.trim() || busy === "rewind-analyze"} onClick={() => void analyzeRewind()}>
						分析最近一轮
					</Button>
					<Button
						variant="primary"
						size="sm"
						disabled={!session.trim() || !rewindPlan?.canApply || !!busy}
						onClick={() => setPendingConfirm({ kind: "rewind" })}
					>
						应用撤回
					</Button>
				</div>
				{rewindPlan && (
					<div className="mt-3">
						<DataList
							items={[
								{ label: "可应用", value: rewindPlan.canApply ? "是" : "否" },
								{ label: "轮次", value: rewindPlan.turn ?? "—" },
								{ label: "会话", value: rewindPlan.session ?? session },
							]}
						/>
						<textarea className={`${AREA_CLASS} mt-2`} readOnly aria-label="撤回文本" value={rewindPlan.text} />
					</div>
				)}
			</PageSection>
			{loadError && <Notice tone="error">{loadError}</Notice>}
			{pendingConfirm && (
				<ConfirmDialog
					title={pendingConfirm.kind === "delete" ? "确认删除技能" : "确认应用撤回"}
					description={confirmDescription}
					confirmLabel={pendingConfirm.kind === "delete" ? t("common.delete") : "确认撤回"}
					cancelLabel={t("common.cancel")}
					closeLabel={t("common.close")}
					danger
					onConfirm={() => void executeConfirmed()}
					onCancel={() => setPendingConfirm(null)}
				/>
			)}
		</div>
	);
});
