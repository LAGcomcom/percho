import type { ArtexPlatform } from "@percho/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArtexIcon } from "../icons/ArtexIcon";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Select } from "../ui/Select";
import type { ArtexClient } from "./client";
import { ImportPlatformsDialog } from "./ImportPlatformsDialog";
import { PlatformDetails } from "./PlatformDetails";
import { PlatformDialog } from "./PlatformDialog";
import { errorText, formatTime, INPUT_CLASS } from "./shared";

type SortMode = "group" | "name" | "recent";

const SORT_OPTIONS = [
	{ value: "group", label: "按分组" },
	{ value: "name", label: "按名称" },
	{ value: "recent", label: "按更新时间" },
] as const;

function HealthPill({ platform }: { platform: ArtexPlatform }) {
	const health = platform.lastHealth;
	if (!platform.enabled) {
		return <span className="rounded-full bg-hover px-2 py-0.5 text-ui-10 text-ink-faint">已停用</span>;
	}
	if (!health) {
		return <span className="rounded-full bg-hover px-2 py-0.5 text-ui-10 text-ink-faint">未测试</span>;
	}
	return health.ok ? (
		<span
			className="rounded-full bg-hover px-2 py-0.5 text-ui-10 text-ok"
			title={`最近检测 ${formatTime(health.checkedAt)}`}
		>
			在线{health.version ? ` · v${health.version}` : ""}
			{health.latencyMs !== undefined ? ` · ${health.latencyMs}ms` : ""}
		</span>
	) : (
		<span
			className="rounded-full bg-hover px-2 py-0.5 text-ui-10 text-err"
			title={health.error ?? "连接失败"}
		>
			离线
		</span>
	);
}

export function ArtexPage({ client }: { client: ArtexClient }) {
	const [platforms, setPlatforms] = useState<ArtexPlatform[] | null>(null);
	const [loading, setLoading] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [groupFilter, setGroupFilter] = useState("all");
	const [sort, setSort] = useState<SortMode>("group");
	const [expandedId, setExpandedId] = useState<string | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);
	const [dialog, setDialog] = useState<{ mode: "create" } | { mode: "edit"; platform: ArtexPlatform } | null>(
		null,
	);
	const [importOpen, setImportOpen] = useState(false);
	const [removing, setRemoving] = useState<ArtexPlatform | null>(null);
	const [testingAll, setTestingAll] = useState(false);

	const load = useCallback(async () => {
		setLoading(true);
		setLoadError(null);
		try {
			const list = await client.listPlatforms();
			setPlatforms(list);
		} catch (cause) {
			setLoadError(errorText(cause));
		} finally {
			setLoading(false);
		}
	}, [client]);

	useEffect(() => {
		void load();
	}, [load]);

	const patchPlatform = (updated: ArtexPlatform) => {
		setPlatforms((prev) => (prev ? prev.map((item) => (item.id === updated.id ? updated : item)) : prev));
	};

	const testOne = async (platform: ArtexPlatform) => {
		setBusyId(platform.id);
		setActionError(null);
		try {
			const result = await client.refreshPlatform(platform.id);
			if (result.platform) patchPlatform(result.platform);
			else await load();
			if (!result.ok) setActionError(`「${platform.name}」连接失败：${result.health.error ?? "未知错误"}`);
		} catch (cause) {
			setActionError(errorText(cause));
		} finally {
			setBusyId(null);
		}
	};

	const testAll = async () => {
		if (!platforms) return;
		setTestingAll(true);
		setActionError(null);
		try {
			const results = await Promise.allSettled(
				platforms
					.filter((platform) => platform.enabled)
					.map((platform) => client.refreshPlatform(platform.id)),
			);
			const failed = results.filter((item) => item.status === "rejected").length;
			await load();
			if (failed > 0) setActionError(`${failed} 个平台刷新时发生异常`);
		} catch (cause) {
			setActionError(errorText(cause));
		} finally {
			setTestingAll(false);
		}
	};

	const remove = async (platform: ArtexPlatform) => {
		setActionError(null);
		try {
			await client.deletePlatform(platform.id);
			setPlatforms((prev) => (prev ? prev.filter((item) => item.id !== platform.id) : prev));
			if (expandedId === platform.id) setExpandedId(null);
		} catch (cause) {
			setActionError(errorText(cause));
		} finally {
			setRemoving(null);
		}
	};

	const groups = useMemo(() => {
		const set = new Set<string>();
		for (const platform of platforms ?? []) if (platform.group) set.add(platform.group);
		return [...set].sort((a, b) => a.localeCompare(b, "zh-CN"));
	}, [platforms]);

	const visible = useMemo(() => {
		const keyword = query.trim().toLowerCase();
		const list = (platforms ?? []).filter((platform) => {
			if (groupFilter === "__none__" && platform.group) return false;
			if (groupFilter !== "all" && groupFilter !== "__none__" && platform.group !== groupFilter) return false;
			if (!keyword) return true;
			return [platform.name, platform.baseUrl, platform.group ?? "", platform.note ?? "", ...platform.tags]
				.join(" ")
				.toLowerCase()
				.includes(keyword);
		});
		const compare = (a: ArtexPlatform, b: ArtexPlatform): number => {
			if (sort === "name") return a.name.localeCompare(b.name, "zh-CN");
			if (sort === "recent") return b.updatedAt.localeCompare(a.updatedAt);
			return (a.group ?? "").localeCompare(b.group ?? "", "zh-CN") || a.name.localeCompare(b.name, "zh-CN");
		};
		return [...list].sort(compare);
	}, [platforms, query, groupFilter, sort]);

	const groupOptions = [
		{ value: "all", label: "全部分组" },
		...groups.map((group) => ({ value: group, label: group })),
		...(platforms?.some((platform) => !platform.group) ? [{ value: "__none__", label: "未分组" }] : []),
	];

	const count = platforms?.length ?? 0;
	const online = (platforms ?? []).filter((platform) => platform.lastHealth?.ok).length;

	return (
		<section className="flex h-full min-h-0 flex-col bg-canvas text-ink" aria-label="ARTEX 多平台管理">
			<header className="shrink-0 border-b border-border/60 bg-surface">
				<div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 sm:px-5">
					<div className="flex min-w-0 items-center gap-2.5">
						<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-ink text-on-ink">
							<ArtexIcon size={19} />
						</span>
						<div className="min-w-0">
							<h1 className="truncate text-ui-15 font-semibold text-ink">ARTEX</h1>
							<p className="truncate text-ui-10 text-ink-faint">
								Percho 原生工作区 · {count} 个平台 · {online} 个在线
							</p>
						</div>
					</div>
					<div className="ml-auto flex flex-wrap items-center gap-2">
						<Button size="sm" onClick={testAll} disabled={testingAll || !platforms?.length}>
							{testingAll ? "刷新中…" : "批量刷新"}
						</Button>
						<Button size="sm" onClick={() => setImportOpen(true)}>
							导入 JSON
						</Button>
						<Button size="sm" variant="primary" onClick={() => setDialog({ mode: "create" })}>
							添加平台
						</Button>
					</div>
				</div>
			</header>

			<div className="edge-fade min-h-0 flex-1 overflow-y-auto">
				<main className="mx-auto min-h-full w-full max-w-6xl px-3 pb-12 pt-3 sm:px-5">
					{(actionError || loadError) && (
						<div
							role="alert"
							className="mb-3 rounded-lg border border-border bg-surface px-3 py-2 text-ui-11 text-err"
						>
							{actionError ?? loadError}
						</div>
					)}

					<div className="mb-3 flex flex-wrap items-center gap-2">
						<input
							className={`${INPUT_CLASS} min-w-40 flex-1`}
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							placeholder="搜索平台名称、地址、标签…"
							aria-label="搜索平台"
						/>
						<div className="w-36">
							<Select
								value={groupFilter}
								onChange={setGroupFilter}
								options={groupOptions}
								ariaLabel="按分组筛选"
							/>
						</div>
						<div className="w-32">
							<Select
								value={sort}
								onChange={(value) => setSort(value as SortMode)}
								options={SORT_OPTIONS}
								ariaLabel="排序方式"
							/>
						</div>
					</div>

					{platforms === null && loading && (
						<p className="py-16 text-center text-ui-12 text-ink-faint">正在读取 ARTEX 平台…</p>
					)}
					{platforms === null && !loading && loadError && (
						<div className="py-16 text-center">
							<p className="text-ui-12 text-err">{loadError}</p>
							<Button size="sm" className="mt-3" onClick={() => void load()}>
								重试
							</Button>
						</div>
					)}
					{platforms !== null && !platforms.length && (
						<div className="rounded-2xl border border-dashed border-border bg-surface px-4 py-14 text-center">
							<ArtexIcon size={28} className="mx-auto text-ink-faint" />
							<p className="mt-3 text-ui-13 text-ink">还没有 ARTEX 平台</p>
							<p className="mt-1 text-ui-11 text-ink-faint">
								先添加一个 ARTEX 实例的地址与 agent.token；之后在对话里用 @平台名 让它管理对应平台。
							</p>
							<Button
								size="sm"
								variant="primary"
								className="mt-4"
								onClick={() => setDialog({ mode: "create" })}
							>
								添加第一个平台
							</Button>
						</div>
					)}
					{platforms !== null && platforms.length > 0 && visible.length === 0 && (
						<p className="py-16 text-center text-ui-12 text-ink-faint">没有匹配的平台</p>
					)}

					<div className="space-y-2.5">
						{visible.map((platform) => {
							const expanded = expandedId === platform.id;
							const health = platform.lastHealth;
							return (
								<article
									key={platform.id}
									className="rounded-xl border border-border bg-surface px-3.5 py-3"
									data-artex-platform={platform.id}
								>
									<div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
										<div className="min-w-0 flex-1">
											<div className="flex flex-wrap items-center gap-2">
												<h2 className="truncate text-ui-14 font-semibold text-ink">{platform.name}</h2>
												{platform.group && (
													<span className="rounded-full bg-hover px-2 py-0.5 text-ui-10 text-ink-dim">
														{platform.group}
													</span>
												)}
												<HealthPill platform={platform} />
												{platform.tags.map((tag) => (
													<span key={tag} className="text-ui-10 text-ink-faint">
														#{tag}
													</span>
												))}
											</div>
											<p className="mt-1 truncate font-mono text-ui-11 text-ink-dim">{platform.baseUrl}</p>
											<p className="mt-1 text-ui-10 text-ink-faint">
												令牌：
												{platform.tokenConfigured
													? platform.tokenMode === "file"
														? `文件 ${platform.tokenFilePath ?? ""}`
														: "已保存（加密）"
													: "未配置"}
												{health && ` · 最近检测 ${formatTime(health.checkedAt)}`}
												{health && !health.ok && health.error ? ` · ${health.error}` : ""}
											</p>
											{platform.note && <p className="mt-1 text-ui-11 text-ink-faint">{platform.note}</p>}
										</div>
										<div className="flex flex-wrap items-center gap-1.5">
											<Button
												size="sm"
												onClick={() => void testOne(platform)}
												disabled={busyId === platform.id || testingAll}
											>
												{busyId === platform.id ? "测试中…" : "测试"}
											</Button>
											<Button size="sm" onClick={() => setExpandedId(expanded ? null : platform.id)}>
												{expanded ? "收起详情" : "查看详情"}
											</Button>
											<Button size="sm" onClick={() => setDialog({ mode: "edit", platform })}>
												编辑
											</Button>
											<Button size="sm" tone="danger" onClick={() => setRemoving(platform)}>
												删除
											</Button>
										</div>
									</div>
									{expanded && <PlatformDetails client={client} platform={platform} />}
								</article>
							);
						})}
					</div>
				</main>
			</div>

			{dialog && (
				<PlatformDialog
					client={client}
					{...(dialog.mode === "edit" ? { platform: dialog.platform } : {})}
					onClose={() => setDialog(null)}
					onSaved={(saved) => {
						patchPlatform(saved);
						setPlatforms((prev) => {
							if (!prev) return [saved];
							return prev.some((item) => item.id === saved.id)
								? prev.map((item) => (item.id === saved.id ? saved : item))
								: [...prev, saved];
						});
						setDialog(null);
					}}
				/>
			)}
			{importOpen && (
				<ImportPlatformsDialog
					client={client}
					onClose={() => setImportOpen(false)}
					onImported={(result) => setPlatforms(result.platforms)}
				/>
			)}
			{removing && (
				<ConfirmDialog
					title={`删除平台「${removing.name}」？`}
					description="会同时删除保存在 Percho 的令牌配置；ARTEX 服务端本身不受影响。"
					confirmLabel="删除"
					cancelLabel="取消"
					danger
					onConfirm={() => void remove(removing)}
					onCancel={() => setRemoving(null)}
				/>
			)}
		</section>
	);
}
