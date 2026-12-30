import type { QingLanHostPatch } from "@percho/shared";
import { memo, useEffect, useState } from "react";
import { useT } from "../../i18n";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Switch } from "../ui/Switch";
import type { QingLanHostSummary, QingLanHostStatusResult, QingLanStatusView } from "./types";
import {
	DataList,
	EmptyState,
	Notice,
	PageSection,
	Rule,
	formatDateTime,
	messageOf,
	record,
	type RunAction,
} from "./shared";

function patchesFrom(value: unknown): QingLanHostPatch[] {
	const source = record(value) && record(value.plan) ? value.plan : value;
	if (!record(source) || !Array.isArray(source.patches)) return [];
 return source.patches.filter((item): item is QingLanHostPatch => {
  if (!record(item)) return false;
  return (
   typeof item.id === "string" &&
   typeof item.name === "string" &&
   typeof item.group === "string" &&
   typeof item.groupLabel === "string" &&
   typeof item.risk === "string"
  );
 });
}

function hostResult(value: unknown): QingLanHostStatusResult {
	const source = record(value) && record(value.plan) ? value.plan : value;
	if (!record(source)) return { ok: false, error: "宿主未返回状态" };
	return {
		ok: typeof source.ok === "boolean" ? source.ok : true,
		...(record(source.host)
			? {
					host: {
						version: typeof source.host.version === "string" ? source.host.version : "—",
						surface: typeof source.host.surface === "string" ? source.host.surface : "—",
						root: typeof source.host.root === "string" ? source.host.root : "—",
					},
				}
			: {}),
		...(record(source.summary) ? { summary: source.summary } : {}),
		patches: patchesFrom(source),
		...(typeof source.officialFilesTouched === "boolean"
			? { officialFilesTouched: source.officialFilesTouched }
			: {}),
		...(typeof source.error === "string" ? { error: source.error } : {}),
	};
}

function countPatches(patches: QingLanHostPatch[]): QingLanHostSummary {
	const groups = new Set(patches.map((patch) => patch.group));
	return {
		total: patches.length,
		groups: groups.size,
		standard: patches.filter((patch) => patch.risk === "standard").length,
		high: patches.filter((patch) => patch.risk === "high").length,
		selected: patches.filter((patch) => patch.enabled ?? (patch.risk === "high" ? false : patch.defaultEnabled)).length,
		unsupported: patches.filter((patch) => !patch.supported).length,
		applied: patches.filter((patch) => patch.applied).length,
	};
}

function isChecked(patch: QingLanHostPatch): boolean {
 return patch.enabled ?? (patch.risk === "high" ? false : patch.defaultEnabled);
}

export const HostTab = memo(function HostTab({
	status,
	runAction,
	saveRefresh,
}: {
	status: QingLanStatusView;
	runAction: RunAction;
	saveRefresh: () => void;
}) {
	const t = useT();
	const [data, setData] = useState<QingLanHostStatusResult | null>(null);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState("");
	const [note, setNote] = useState("");
	const [result, setResult] = useState<unknown>(null);
	const [confirming, setConfirming] = useState<"apply" | "revert" | null>(null);
	const patches = data?.patches ?? [];
	const counted = countPatches(patches);
	const summary: Partial<QingLanHostSummary> = { ...counted, ...data?.summary };

	const load = async () => {
		setLoading(true);
		setNote("");
		try {
			setData(hostResult(await runAction("host-status")));
		} catch (error) {
			setNote(messageOf(error));
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		void load();
	}, [runAction]);

	const preview = async () => {
		setBusy("preview");
		setNote("");
		try {
			const value = await runAction("host-plan");
			setResult(value);
			const next = hostResult(value);
			if (next.patches?.length) setData(next);
		} catch (error) {
			setNote(messageOf(error));
		} finally {
			setBusy("");
		}
	};

	const toggle = async (patch: QingLanHostPatch, enabled: boolean) => {
		setBusy(`toggle:${patch.id}`);
		setNote("");
		try {
			const value = await runAction("host-toggle", { id: patch.id, enabled });
			const next = hostResult(value);
			if (next.patches?.length) {
				setData(next);
			} else {
				setData((previous) =>
					previous
						? {
								...previous,
								patches: previous.patches?.map((item) =>
									item.id === patch.id ? { ...item, enabled } : item,
								),
							}
						: previous,
				);
			}
		} catch (error) {
			setNote(messageOf(error));
		} finally {
			setBusy("");
		}
	};

	const apply = async (mode: "apply" | "revert") => {
		setConfirming(null);
		setBusy(mode);
		setNote("");
		try {
			const value = await runAction(mode === "apply" ? "host-apply" : "host-revert", { confirm: true });
			setResult(value);
			const next = hostResult(value);
			if (next.error) setNote(next.error);
			await load();
			saveRefresh();
		} catch (error) {
			setNote(messageOf(error));
		} finally {
			setBusy("");
		}
	};

	const grouped = new Map<string, { label: string; patches: QingLanHostPatch[] }>();
	for (const patch of patches) {
		const existing = grouped.get(patch.group);
		if (existing) existing.patches.push(patch);
		else grouped.set(patch.group, { label: patch.groupLabel, patches: [patch] });
	}

	return (
		<div>
			<PageSection
				title="宿主兼容"
				description="补丁只作用于当前宿主安装面；高危项默认关闭，应用和还原都需要确认。"
			>
				{loading ? (
					<p className="py-4 text-ui-12 text-ink-faint">正在读取宿主补丁清单…</p>
				) : (
					<>
						<DataList
							items={[
								{ label: "宿主", value: data?.host ? `${data.host.version} · ${data.host.surface}` : "—" },
								{ label: "安装目录", value: data?.host?.root ?? "—" },
								{ label: "分组 / 补丁", value: `${summary.groups ?? 0} 组 / ${summary.total ?? 0} 条` },
								{ label: "标准 / 高危", value: `${summary.standard ?? 0} / ${summary.high ?? 0}` },
								{ label: "已选 / 已应用", value: `${summary.selected ?? 0} / ${summary.applied ?? 0}` },
								{
									label: "官方文件",
									value:
										data?.officialFilesTouched ?? status.hostPolicy.officialFilesTouched ? "已改动" : "未改动",
								},
								{
									label: "最近应用",
									value: formatDateTime(status.hostPolicy.lastAppliedAt),
								},
								{
									label: "最近还原",
									value: formatDateTime(status.hostPolicy.lastRevertedAt),
								},
							]}
						/>
						<div className="mt-3 flex flex-wrap gap-2">
							<Button size="sm" disabled={!!busy} onClick={() => void load()}>
								刷新清单
							</Button>
							<Button size="sm" disabled={!!busy} onClick={() => void preview()}>
								{busy === "preview" ? "预演中" : "预演"}
							</Button>
							<Button variant="primary" size="sm" disabled={!!busy} onClick={() => setConfirming("apply")}>
								应用选中补丁
							</Button>
							<Button tone="danger" size="sm" disabled={!!busy} onClick={() => setConfirming("revert")}>
								还原宿主
							</Button>
						</div>
						{note && <Notice tone="error">{note}</Notice>}
						{result !== null && (
							<pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-hover p-3 font-mono text-ui-11 text-ink-dim">
								{JSON.stringify(result, null, 2)}
							</pre>
						)}
					</>
				)}
			</PageSection>
			<Rule />
			<PageSection title="补丁清单">
				{patches.length === 0 ? (
					<EmptyState>当前宿主没有返回可列出的补丁。</EmptyState>
				) : (
					<div className="space-y-4">
						{[...grouped.entries()].map(([id, group]) => (
							<div key={id}>
								<div className="flex items-center justify-between gap-3 py-1">
									<h3 className="text-ui-12 font-medium text-ink-2">{group.label}</h3>
									<span className="font-mono text-ui-10 text-ink-faint">{group.patches.length} 条</span>
								</div>
								<ul>
									{group.patches.map((patch) => (
										<li key={patch.id} className="flex min-w-0 items-start gap-3 py-2">
											<span className="min-w-0 flex-1">
												<span className="flex flex-wrap items-baseline gap-2">
													<span className="text-ui-12 text-ink">{patch.name}</span>
													<span className={patch.risk === "high" ? "text-ui-10 text-err" : "text-ui-10 text-ink-faint"}>
														{patch.risk === "high" ? "高危 · 默认关" : "标准"}
													</span>
													{patch.applied && <span className="text-ui-10 text-ok">已应用</span>}
												</span>
												<span className="mt-0.5 block text-ui-11 leading-relaxed text-ink-faint">
													{patch.description}
													{!patch.supported && ` ${patch.unsupportedReason ?? "当前宿主不支持"}`}
												</span>
												<span className="mt-0.5 block break-words font-mono text-ui-10 text-ink-faint">
													{patch.surfaces.join(" · ")}
												</span>
											</span>
											<Switch
												aria-label={`启用宿主补丁 ${patch.name}`}
												checked={isChecked(patch)}
												disabled={!patch.supported || !!busy}
												onCheckedChange={(enabled) => void toggle(patch, enabled)}
											/>
										</li>
									))}
								</ul>
							</div>
						))}
					</div>
				)}
			</PageSection>
			{confirming && (
				<ConfirmDialog
					title={confirming === "apply" ? "确认应用宿主补丁" : "确认还原宿主"}
					description={
						confirming === "apply"
							? "当前选中的补丁会写入宿主安装面，高危项也会随之生效。"
							: "还原会撤回 QingLanPierce 写入宿主的补丁并恢复备份。"
					}
					confirmLabel={confirming === "apply" ? "应用补丁" : "确认还原"}
					cancelLabel={t("common.cancel")}
					closeLabel={t("common.close")}
					danger
					onConfirm={() => void apply(confirming)}
					onCancel={() => setConfirming(null)}
				/>
			)}
		</div>
	);
});
