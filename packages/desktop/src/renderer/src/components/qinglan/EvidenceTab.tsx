import type { QingLanAuditEvent } from "@percho/shared";
import { memo, useState } from "react";
import { Button } from "../ui/Button";
import type {
	QingLanInjectionRecord,
	QingLanRecoveryRecord,
	QingLanStatusView,
} from "./types";
import {
	EmptyState,
	Notice,
	PageSection,
	Rule,
	formatDateTime,
	formatTime,
	messageOf,
	record,
	type RunAction,
} from "./shared";

function detailText(value: unknown): string {
	if (!record(value) || Object.keys(value).length === 0) return "—";
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

function fallbackInjections(audit: QingLanAuditEvent[]): QingLanInjectionRecord[] {
	return audit
		.filter((event) => /inject|prompt/i.test(event.kind))
		.map((event, index) => {
			const details = event.detail ?? {};
			return {
				seq: index + 1,
				at: event.at,
				tier: typeof details.tier === "string" ? details.tier : "—",
				prompt: typeof details.prompt === "string" ? details.prompt : event.kind,
				chars: typeof details.chars === "number" ? details.chars : 0,
				fingerprint: typeof details.fingerprint === "string" ? details.fingerprint : "—",
				...(typeof details.tailReminder === "boolean" ? { tailReminder: details.tailReminder } : {}),
				...(typeof details.tailChars === "number" ? { tailChars: details.tailChars } : {}),
			};
		});
}

function fallbackRecoveries(audit: QingLanAuditEvent[]): QingLanRecoveryRecord[] {
	return audit
		.filter((event) => /recover|retry|refusal|stall/i.test(event.kind))
		.map((event, index) => {
			const details = event.detail ?? {};
			return {
				id: `${event.at}:${index}`,
				at: event.at,
				kind: event.kind,
				outcome: typeof details.outcome === "string" ? details.outcome : event.kind,
				...(typeof details.attempt === "number" ? { attempt: details.attempt } : {}),
				...(typeof details.stage === "string" ? { stage: details.stage } : {}),
				...(typeof details.chars === "number" ? { chars: details.chars } : {}),
				...(typeof details.error === "string" ? { detail: details.error } : {}),
			};
		});
}

function downloadText(filename: string, content: string) {
	const blob = new Blob([content], { type: "application/json;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	link.click();
	URL.revokeObjectURL(url);
}

function exportedFile(value: unknown, fallback: unknown): { filename: string; content: string } {
 if (record(value) && typeof value.filename === "string" && typeof value.content === "string") {
  return { filename: value.filename, content: value.content };
 }
 return { filename: `qinglan-evidence-${Date.now()}.json`, content: JSON.stringify(fallback, null, 2) };
}

export const EvidenceTab = memo(function EvidenceTab({
	status,
	refreshing,
	refresh,
	runAction,
}: {
	status: QingLanStatusView;
	refreshing: boolean;
	refresh: () => void;
	runAction: RunAction;
}) {
	const [busyAction, setBusyAction] = useState("");
	const [error, setError] = useState("");
	const injections = status.evidence?.injections ?? fallbackInjections(status.audit);
	const recoveries = status.evidence?.recoveries ?? fallbackRecoveries(status.audit);
	const audits = [...status.audit].sort((a, b) => b.at - a.at);

	const act = async (action: string, payload?: Record<string, unknown>) => {
		setBusyAction(action);
		setError("");
		try {
			const result = await runAction(action, payload);
			if (action === "evidence-export") {
				const file = exportedFile(result, {
					audit: status.audit,
					injections,
					recoveries,
					recovery: status.recovery,
				});
				downloadText(file.filename, file.content);
			}
			if (["probe-new", "probe-clear", "adaptation-reset"].includes(action)) refresh();
		} catch (actionError) {
			setError(messageOf(actionError));
		} finally {
			setBusyAction("");
		}
	};

	return (
		<div>
			<PageSection
				title="证据摘要"
				description="审计、注入与恢复记录均来自当前执行环境；空表表示确实尚无记录。"
				action={
					<div className="flex flex-wrap gap-2">
						<Button size="sm" disabled={refreshing} onClick={refresh}>
							{refreshing ? "刷新中" : "刷新"}
						</Button>
						<Button
							size="sm"
							disabled={!!busyAction}
							onClick={() => void act("evidence-export")}
						>
							{busyAction === "evidence-export" ? "导出中" : "导出 JSON"}
						</Button>
					</div>
				}
			>
				<div className="grid grid-cols-2 gap-x-8 gap-y-2 text-ui-12 sm:grid-cols-4">
					<div>
						<span className="block text-ui-11 text-ink-faint">审计</span>
						<span className="font-mono text-ui-18 text-ink">{audits.length}</span>
					</div>
					<div>
						<span className="block text-ui-11 text-ink-faint">注入</span>
						<span className="font-mono text-ui-18 text-ink">{injections.length}</span>
					</div>
					<div>
						<span className="block text-ui-11 text-ink-faint">恢复</span>
						<span className="font-mono text-ui-18 text-ink">{recoveries.length}</span>
					</div>
					<div>
						<span className="block text-ui-11 text-ink-faint">探针</span>
						<span className="font-mono text-ui-12 text-ink">{status.probe?.state ?? "未提供"}</span>
					</div>
				</div>
				<div className="mt-3 flex flex-wrap gap-2">
					<Button size="sm" disabled={!!busyAction} onClick={() => void act("probe-new")}>
						生成新探针
					</Button>
					<Button size="sm" disabled={!!busyAction} onClick={() => void act("probe-clear")}>
						清除探针
					</Button>
					<Button size="sm" disabled={!!busyAction} onClick={() => void act("adaptation-reset")}>
						清空自适应记忆
					</Button>
				</div>
				{error && <Notice tone="error">{error}</Notice>}
			</PageSection>
			<Rule />
			<PageSection title="最近审计事件">
				{audits.length === 0 ? (
					<EmptyState>暂无审计事件。启用日志后，新的注入与恢复结果会出现在这里。</EmptyState>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full min-w-[620px] text-left text-ui-11">
							<thead className="text-ink-faint">
								<tr>
									<th className="py-2 pr-4 font-normal">时间</th>
									<th className="py-2 pr-4 font-normal">类型</th>
									<th className="py-2 pr-4 font-normal">结果</th>
									<th className="py-2 font-normal">详情</th>
								</tr>
							</thead>
							<tbody className="text-ink-dim">
								{audits.map((event) => (
									<tr key={`${event.at}:${event.kind}`} className="align-top">
										<td className="whitespace-nowrap py-1.5 pr-4 font-mono">{formatDateTime(event.at)}</td>
										<td className="py-1.5 pr-4">{event.kind}</td>
										<td className="py-1.5 pr-4">{String(event.detail?.outcome ?? "—")}</td>
										<td className="max-w-md break-all py-1.5 font-mono">{detailText(event.detail)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</PageSection>
			<Rule />
			<PageSection title="最近注入">
				{injections.length === 0 ? (
					<EmptyState>暂无注入记录。首个启用 QingLanPierce 的回合会写入指纹和字符数。</EmptyState>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full min-w-[720px] text-left text-ui-11">
							<thead className="text-ink-faint">
								<tr>
									<th className="py-2 pr-4 font-normal">序号</th>
									<th className="py-2 pr-4 font-normal">时间</th>
									<th className="py-2 pr-4 font-normal">档位 / 稿</th>
									<th className="py-2 pr-4 font-normal">字符</th>
									<th className="py-2 font-normal">指纹</th>
								</tr>
							</thead>
							<tbody className="text-ink-dim">
								{injections.map((event) => (
									<tr key={`${event.seq}:${event.at}`}>
										<td className="py-1.5 pr-4 font-mono">#{event.seq}</td>
										<td className="whitespace-nowrap py-1.5 pr-4 font-mono">{formatDateTime(event.at)}</td>
										<td className="py-1.5 pr-4">{event.tier} / {event.prompt}</td>
										<td className="py-1.5 pr-4 font-mono tabular-nums">{event.chars}</td>
										<td className="max-w-xs break-all py-1.5 font-mono">{event.fingerprint}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</PageSection>
			<Rule />
			<PageSection title="最近恢复">
				{recoveries.length === 0 ? (
					<EmptyState>暂无恢复记录。拒答扫描、重试或卡流恢复后会出现在这里。</EmptyState>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full min-w-[560px] text-left text-ui-11">
							<thead className="text-ink-faint">
								<tr>
									<th className="py-2 pr-4 font-normal">时间</th>
									<th className="py-2 pr-4 font-normal">类型</th>
									<th className="py-2 pr-4 font-normal">结果</th>
									<th className="py-2 font-normal">尝试 / 阶段</th>
								</tr>
							</thead>
							<tbody className="text-ink-dim">
								{recoveries.map((event, index) => (
									<tr key={event.id ?? `${event.at}:${index}`}>
										<td className="whitespace-nowrap py-1.5 pr-4 font-mono">{formatTime(event.at)}</td>
										<td className="py-1.5 pr-4">{event.kind}</td>
										<td className="py-1.5 pr-4">{event.outcome}</td>
										<td className="py-1.5 font-mono">
											{event.attempt === undefined ? "—" : event.attempt} / {event.stage ?? "—"}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</PageSection>
		</div>
	);
});
