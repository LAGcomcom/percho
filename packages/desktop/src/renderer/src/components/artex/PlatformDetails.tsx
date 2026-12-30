import type {
	ArtexApprovalsResponse,
	ArtexDetailSection,
	ArtexFindingSummary,
	ArtexOverview,
	ArtexPlatform,
	ArtexPlatformDetailResult,
	ArtexTaskSummary,
} from "@percho/shared";
import { useEffect, useState } from "react";
import type { ArtexClient } from "./client";
import { asArray, asRecord, errorText, formatTime, num, str } from "./shared";

const SECTIONS: Array<{ id: ArtexDetailSection; label: string }> = [
	{ id: "overview", label: "概览" },
	{ id: "tasks", label: "任务" },
	{ id: "findings", label: "发现" },
	{ id: "approvals", label: "待审批" },
	{ id: "traffic", label: "流量" },
];

function Stat({ label, value }: { label: string; value: string | number }) {
	return (
		<div className="rounded-lg border border-border bg-canvas px-2.5 py-1.5">
			<div className="text-ui-10 text-ink-faint">{label}</div>
			<div className="mt-0.5 font-mono text-ui-13 text-ink">{value}</div>
		</div>
	);
}

function OverviewView({ data }: { data: unknown }) {
	const record = asRecord(data);
	const overview = record as ArtexOverview;
	const tasks = asRecord(overview.tasks);
	const findings = asRecord(overview.findings);
	const byStatus = asRecord(tasks.by_status);
	const active = str(tasks.active);
	return (
		<div className="space-y-3">
			<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
				<Stat label="任务" value={num(tasks.total) ?? 0} />
				<Stat label="发现" value={num(findings.total) ?? 0} />
				<Stat label="待审批" value={num(overview.pending_approvals) ?? 0} />
				<Stat label="流量交换" value={num(overview.traffic_exchanges) ?? 0} />
			</div>
			<div className="flex flex-wrap gap-x-4 gap-y-1 text-ui-11 text-ink-faint">
				{overview.version && <span>v{overview.version}</span>}
				{overview.engine_ready !== undefined && (
					<span>引擎：{overview.engine_ready ? "就绪" : "未就绪"}</span>
				)}
				{active && <span>活动任务：{active}</span>}
				{overview.traffic_enabled !== undefined && (
					<span>流量捕获：{overview.traffic_enabled ? "开启" : "关闭"}</span>
				)}
				{overview.traffic_proxy && <span>代理：{overview.traffic_proxy}</span>}
				{overview.generated_at && <span>生成于 {overview.generated_at}</span>}
			</div>
			<div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
				{Object.entries(byStatus).map(([status, count]) => (
					<Stat key={status} label={status} value={num(count) ?? String(count)} />
				))}
			</div>
			<div className="flex flex-wrap gap-2 text-ui-11">
				{(["critical", "high", "medium", "low"] as const).map((key) => (
					<span key={key} className="rounded-full bg-hover px-2 py-0.5 text-ink-dim">
						{key}: {num(findings[key as keyof typeof findings]) ?? 0}
					</span>
				))}
			</div>
		</div>
	);
}

function TasksView({ data }: { data: unknown }) {
	const tasks = asArray<ArtexTaskSummary>(asRecord(data).tasks);
	if (!tasks.length) return <p className="text-ui-11 text-ink-faint">暂无任务</p>;
	return (
		<ul className="space-y-1.5">
			{tasks.slice(0, 50).map((task, index) => (
				<li key={`${task.id ?? index}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-11">
					<span className="font-mono text-ink-dim">#{String(task.id ?? "?")}</span>
					<span className="min-w-0 flex-1 truncate text-ink">
						{task.name ?? task.description ?? "（未命名任务）"}
					</span>
					<span className="rounded-full bg-hover px-2 py-0.5 text-ui-10 text-ink-dim">
						{task.status ?? "?"}
					</span>
				</li>
			))}
		</ul>
	);
}

function FindingsView({ data }: { data: unknown }) {
	const direct = asArray<ArtexFindingSummary>(data);
	const findings = direct.length ? direct : asArray<ArtexFindingSummary>(asRecord(data).items);
	if (!findings.length) return <p className="text-ui-11 text-ink-faint">暂无发现</p>;
	return (
		<ul className="space-y-1.5">
			{findings.slice(0, 50).map((finding, index) => (
				<li
					key={`${finding.id ?? index}`}
					className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-11"
				>
					<span className="rounded-full bg-hover px-2 py-0.5 text-ui-10 text-ink-dim">
						{finding.severity ?? "?"}
					</span>
					<span className="min-w-0 flex-1 truncate text-ink">
						{finding.name ?? finding.summary ?? "（未命名发现）"}
					</span>
					<span className="text-ui-10 text-ink-faint">{finding.status ?? ""}</span>
				</li>
			))}
		</ul>
	);
}

function ApprovalsView({ data }: { data: unknown }) {
	const approvals = asRecord(data) as ArtexApprovalsResponse;
	const items = approvals.pending ?? [];
	if (!items.length) return <p className="text-ui-11 text-ink-faint">暂无待审批项</p>;
	return (
		<ul className="space-y-1.5">
			{items.slice(0, 30).map((item, index) => (
				<li key={`${item.id ?? index}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-11">
					<span className="font-mono text-ui-10 text-ink-faint">#{String(item.id ?? "?")}</span>
					<span className="text-ink">{item.tool_name ?? "?"}</span>
					<span className="text-ui-10 text-ink-faint">agent {item.agent_name ?? "?"}</span>
					{item.task_id && <span className="text-ui-10 text-ink-faint">task {item.task_id}</span>}
					<span className="ml-auto text-ui-10 text-ink-faint">{formatTime(item.created_at)}</span>
				</li>
			))}
		</ul>
	);
}

function TrafficView({ data }: { data: unknown }) {
	const record = asRecord(data);
	const exchanges = asArray<Record<string, unknown>>(record.exchanges);
	if (!exchanges.length) return <p className="text-ui-11 text-ink-faint">暂无流量</p>;
	return (
		<ul className="space-y-1.5">
			{exchanges.slice(0, 30).map((exchange, index) => (
				<li
					key={`${String(exchange.id ?? index)}`}
					className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-11"
				>
					<span className="font-mono text-ui-10 text-ink-faint">{str(exchange.method) ?? "?"}</span>
					<span className="rounded-full bg-hover px-1.5 py-0.5 font-mono text-ui-10 text-ink-dim">
						{String(exchange.status ?? "?")}
					</span>
					<span className="min-w-0 flex-1 truncate font-mono text-ui-10 text-ink">
						{str(exchange.url) ?? str(exchange.host) ?? "?"}
					</span>
					{num(exchange.resp_len) !== undefined && (
						<span className="text-ui-10 text-ink-faint">{String(exchange.resp_len)} B</span>
					)}
				</li>
			))}
		</ul>
	);
}

export function PlatformDetails({ client, platform }: { client: ArtexClient; platform: ArtexPlatform }) {
	const [section, setSection] = useState<ArtexDetailSection>("overview");
	const [result, setResult] = useState<ArtexPlatformDetailResult | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		setResult(null);
		const params =
			section === "findings" ? { limit: 20, page: 1 } : section === "traffic" ? { page: 0, size: 20 } : {};
		client
			.platformDetail({ id: platform.id, section, params })
			.then((outcome) => {
				if (cancelled) return;
				setResult(outcome);
				if (!outcome.ok) setError(outcome.error ?? "请求失败");
			})
			.catch((cause) => {
				if (!cancelled) setError(errorText(cause));
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [client, platform.id, section]);

	return (
		<div className="mt-3 border-t border-border pt-3">
			<div className="flex flex-wrap gap-1.5">
				{SECTIONS.map((item) => (
					<button
						key={item.id}
						type="button"
						className={`rounded-lg px-2.5 py-1.5 text-ui-11 transition-colors ${
							section === item.id
								? "bg-hover font-medium text-ink"
								: "text-ink-dim hover:bg-hover hover:text-ink"
						}`}
						onClick={() => setSection(item.id)}
					>
						{item.label}
					</button>
				))}
			</div>
			<div className="mt-3">
				{loading && <p className="text-ui-11 text-ink-faint">加载中…</p>}
				{!loading && error && <p className="text-ui-11 text-err">{error}</p>}
				{!loading && !error && result && (
					<>
						{section === "overview" && <OverviewView data={result.data} />}
						{section === "tasks" && <TasksView data={result.data} />}
						{section === "findings" && <FindingsView data={result.data} />}
						{section === "approvals" && <ApprovalsView data={result.data} />}
						{section === "traffic" && <TrafficView data={result.data} />}
					</>
				)}
			</div>
		</div>
	);
}
