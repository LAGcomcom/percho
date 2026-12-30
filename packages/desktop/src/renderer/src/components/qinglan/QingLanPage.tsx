import type { QingLanConfigPatch, QingLanTier } from "@percho/shared";
import type { ComponentType, CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEnvironment } from "../../environment-context";
import { useEdgeFade } from "../../lib/use-edge-fade";
import { useQingLanStore } from "../../stores/qinglan";
import {
	ArchiveIcon,
	DownloadIcon,
	FileTextIcon,
	HistoryIcon,
	InfoIcon,
	PuzzleIcon,
	ServerIcon,
	ShieldIcon,
	SlidersIcon,
	SparklesIcon,
	TargetIcon,
	WarningIcon,
} from "../icons";
import { QingLanIcon } from "../icons/QingLanIcon";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import { AboutTab } from "./AboutTab";
import { AdversarialTab } from "./AdversarialTab";
import { CapabilitiesTab } from "./CapabilitiesTab";
import { createExecutionQingLanClient, type QingLanClient } from "./client";
import { EvidenceTab } from "./EvidenceTab";
import { HostTab } from "./HostTab";
import { PromptTab } from "./PromptTab";
import { StatusTab } from "./StatusTab";
import { Notice } from "./shared";
import { TierTab } from "./TierTab";
import type { QingLanStatusView, QingLanTabId } from "./types";
import { UpdateTab } from "./UpdateTab";
import { WashTab } from "./WashTab";

interface TabDefinition {
	id: QingLanTabId;
	label: string;
	Icon: ComponentType<{ size?: number; className?: string }>;
}

const TABS: ReadonlyArray<TabDefinition> = [
	{ id: "status", label: "状态", Icon: TargetIcon },
	{ id: "tier", label: "档位", Icon: SlidersIcon },
	{ id: "wash", label: "清洗", Icon: SparklesIcon },
	{ id: "adversarial", label: "对抗", Icon: ShieldIcon },
	{ id: "evidence", label: "证据", Icon: HistoryIcon },
	{ id: "capability", label: "能力", Icon: PuzzleIcon },
	{ id: "host", label: "宿主", Icon: ServerIcon },
	{ id: "update", label: "更新", Icon: DownloadIcon },
	{ id: "prompt", label: "提示词", Icon: FileTextIcon },
	{ id: "about", label: "关于", Icon: InfoIcon },
];

const TIER_LABEL: Record<QingLanTier, string> = {
	lite: "L1",
	standard: "L2",
	extreme: "L3",
};

export interface QingLanPageProps {
	/** Optional root-provided adapter for embedding/tests; omitted in production. */
	client?: QingLanClient;
}

function LoadingState() {
	return (
		<div className="flex min-h-48 flex-col items-center justify-center gap-2 text-ui-12 text-ink-faint">
			<QingLanIcon size={24} className="animate-pulse" />
			<span>正在读取 QingLanPierce 状态…</span>
		</div>
	);
}

function LoadFailure({ message, retry }: { message: string; retry: () => void }) {
	return (
		<div className="flex min-h-56 flex-col items-center justify-center gap-3 px-4 text-center">
			<WarningIcon size={22} className="text-err" />
			<div>
				<p className="text-ui-14 font-medium text-ink">当前环境加载失败</p>
				<p className="mt-1 max-w-lg break-words text-ui-11 leading-relaxed text-ink-dim">{message}</p>
			</div>
			<Button variant="primary" size="sm" onClick={retry}>
				重新读取
			</Button>
		</div>
	);
}

function tabPanelId(tab: QingLanTabId) {
	return `qinglan-panel-${tab}`;
}

function tabButtonId(tab: QingLanTabId) {
	return `qinglan-tab-${tab}`;
}

function EmptyWorkspace() {
	return (
		<div className="flex min-h-56 flex-col items-center justify-center gap-2 text-center text-ui-12 text-ink-faint">
			<ArchiveIcon size={20} />
			<p>当前执行环境没有返回 QingLanPierce 状态。</p>
		</div>
	);
}

function PageContent({
	tab,
	status,
	refreshing,
	refresh,
	runAction,
	saving,
	savePatch,
}: {
	tab: QingLanTabId;
	status: QingLanStatusView;
	refreshing: boolean;
	refresh: () => void;
	runAction: (action: string, payload?: Record<string, unknown>) => Promise<unknown>;
	saving: boolean;
	savePatch: (patch: QingLanConfigPatch) => void;
}) {
	switch (tab) {
		case "status":
			return <StatusTab status={status} refresh={refresh} refreshing={refreshing} />;
		case "tier":
			return (
				<TierTab
					tier={status.tier}
					injectionOrder={status.injectionOrder}
					saving={saving}
					savePatch={savePatch}
				/>
			);
		case "wash":
			return <WashTab config={status.config} wash={status.wash} saving={saving} savePatch={savePatch} />;
		case "adversarial":
			return (
				<AdversarialTab config={status.config} saving={saving} savePatch={savePatch} runAction={runAction} />
			);
		case "evidence":
			return <EvidenceTab status={status} refreshing={refreshing} refresh={refresh} runAction={runAction} />;
		case "capability":
			return <CapabilitiesTab status={status} runAction={runAction} />;
		case "host":
			return <HostTab status={status} runAction={runAction} saveRefresh={refresh} />;
		case "update":
			return (
				<UpdateTab
					initial={status.update}
					currentVersion={status.version}
					runAction={runAction}
					refreshStatus={refresh}
				/>
			);
		case "prompt":
			return <PromptTab status={status} config={status.config} saving={saving} savePatch={savePatch} />;
		case "about":
			return <AboutTab status={status} />;
	}
}

export function QingLanPage({ client: providedClient }: QingLanPageProps) {
	const environment = useEnvironment();
	const boundClient = useMemo(
		() => providedClient ?? createExecutionQingLanClient(environment),
		[providedClient, environment],
	);
	const binding = boundClient.binding ?? "default";
	const status = useQingLanStore((state) => state.status);
	const loading = useQingLanStore((state) => state.loading);
	const saving = useQingLanStore((state) => state.saving);
	const loadError = useQingLanStore((state) => state.loadError);
	const saveError = useQingLanStore((state) => state.saveError);
	const actionError = useQingLanStore((state) => state.actionError);
	const lastSavedAt = useQingLanStore((state) => state.lastSavedAt);
	const load = useQingLanStore((state) => state.load);
	const update = useQingLanStore((state) => state.update);
	const run = useQingLanStore((state) => state.run);
	const [activeTab, setActiveTab] = useState<QingLanTabId>("status");
	const contentRef = useRef<HTMLDivElement>(null);
	useEdgeFade(contentRef);

	useEffect(() => {
		void load(boundClient, binding);
	}, [binding, boundClient, load]);

	const savePatch = useCallback(
		(patch: QingLanConfigPatch) => {
			void update(boundClient, patch);
		},
		[boundClient, update],
	);
	const runAction = useCallback(
		(action: string, payload?: Record<string, unknown>) => run(boundClient, action, payload),
		[boundClient, run],
	);
	const refresh = useCallback(() => {
		void load(boundClient, binding, true);
	}, [binding, boundClient, load]);

	const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
		let next = index;
		if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
		else if (event.key === "ArrowLeft") next = (index + TABS.length - 1) % TABS.length;
		else if (event.key === "Home") next = 0;
		else if (event.key === "End") next = TABS.length - 1;
		else return;
		event.preventDefault();
		const nextTab = TABS[next];
		if (!nextTab) return;
		setActiveTab(nextTab.id);
		document.getElementById(tabButtonId(nextTab.id))?.focus();
	};

	const toggleEnabled = (enabled: boolean) => savePatch({ enabled });
	const saveLabel = saving
		? "保存中"
		: saveError
			? "保存失败"
			: lastSavedAt
				? `已保存 ${new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(lastSavedAt))}`
				: loading
					? "读取中"
					: "已同步";

	return (
		<section className="flex h-full min-h-0 flex-col bg-canvas text-ink" aria-label="QingLanPierce 工作区">
			<header className="shrink-0 border-b border-border/60 bg-surface">
				<div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 sm:px-5">
					<div className="flex min-w-0 items-center gap-2.5">
						<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-ink text-on-ink">
							<QingLanIcon size={19} />
						</span>
						<div className="min-w-0">
							<h1 className="truncate text-ui-15 font-semibold text-ink">QingLanPierce</h1>
							<p className="truncate text-ui-10 text-ink-faint">
								Percho 原生工作区 · v{status?.version ?? "—"}
							</p>
						</div>
					</div>
					<div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2">
						<span className="flex items-center gap-2 text-ui-11 text-ink-dim">
							<span>全局</span>
							<Switch
								aria-label="QingLanPierce 全局开关"
								checked={status?.enabled ?? false}
								disabled={!status || saving || loading}
								onCheckedChange={toggleEnabled}
							/>
						</span>
						<span className="rounded-full bg-hover px-2.5 py-1 font-mono text-ui-11 text-ink">
							{status ? TIER_LABEL[status.tier] : "—"}
						</span>
						<span
							className={`text-ui-11 ${saveError ? "text-err" : saving ? "text-warn" : "text-ink-faint"}`}
							role="status"
						>
							{saveLabel}
						</span>
					</div>
				</div>
				<div
					role="tablist"
					aria-label="QingLanPierce 页面"
					className="mx-auto grid w-full max-w-6xl grid-cols-2 gap-1 px-2 pb-2 sm:grid-cols-5 xl:grid-cols-10"
				>
					{TABS.map((tab, index) => {
						const selected = tab.id === activeTab;
						const Icon = tab.Icon;
						return (
							<button
								key={tab.id}
								id={tabButtonId(tab.id)}
								role="tab"
								type="button"
								aria-selected={selected}
								aria-controls={tabPanelId(tab.id)}
								tabIndex={selected ? 0 : -1}
								className={`flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-ui-11 transition-colors ${
									selected ? "bg-hover font-medium text-ink" : "text-ink-dim hover:bg-hover hover:text-ink"
								}`}
								onClick={() => setActiveTab(tab.id)}
								onKeyDown={(event) => handleTabKeyDown(event, index)}
							>
								<Icon size={13} className="shrink-0" />
								<span className="truncate">{tab.label}</span>
							</button>
						);
					})}
				</div>
			</header>
			{(actionError || (saveError && status)) && (
				<div className="mx-auto w-full max-w-6xl px-3 sm:px-5">
					<Notice tone="error">{saveError ?? actionError}</Notice>
				</div>
			)}
			<div
				ref={contentRef}
				className="edge-fade min-h-0 flex-1 overflow-y-auto"
				style={{ "--edge-fade-size": "18px" } as CSSProperties}
			>
				<main className="mx-auto min-h-full w-full max-w-6xl px-3 pb-12 pt-1 sm:px-5">
					{!status && loading && <LoadingState />}
					{!status && !loading && loadError && <LoadFailure message={loadError} retry={refresh} />}
					{!status && !loading && !loadError && <EmptyWorkspace />}
					{status && (
						<div
							id={tabPanelId(activeTab)}
							role="tabpanel"
							aria-labelledby={tabButtonId(activeTab)}
							className="outline-none"
						>
							<PageContent
								tab={activeTab}
								status={status}
								refreshing={loading}
								refresh={refresh}
								runAction={runAction}
								saving={saving}
								savePatch={savePatch}
							/>
						</div>
					)}
					{status && loadError && (
						<Notice
							tone="error"
							action={
								<Button size="sm" disabled={loading} onClick={refresh}>
									重试
								</Button>
							}
						>
							{loadError}
						</Notice>
					)}
				</main>
			</div>
		</section>
	);
}

export default QingLanPage;
