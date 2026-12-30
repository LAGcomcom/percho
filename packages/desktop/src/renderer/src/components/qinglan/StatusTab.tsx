import { memo } from "react";
import { Button } from "../ui/Button";
import { DataList, PageSection, Rule, formatDateTime, formatTime } from "./shared";
import type { QingLanStatusView } from "./types";

function injectionPositionLabel(order: number): string {
	if (order <= -999) return `${order} · 极限抢占`;
	if (order < 0) return `${order} · 身份后注入`;
	if (order === 0) return `${order} · Persona`;
	return `${order} · 常规追加`;
}

function probeLabel(state: QingLanStatusView["probe"]): string {
	if (!state) return "未提供探针结果";
	return {
		idle: "未创建",
		pending: "待回显",
		echoed: "已回显",
		expired: "已过期",
	}[state.state];
}

export const StatusTab = memo(function StatusTab({
	status,
	refresh,
	refreshing,
}: {
	status: QingLanStatusView;
	refresh: () => void;
	refreshing: boolean;
}) {
	const injectionCount =
		status.evidence?.injections.length ??
		status.audit.filter((event) => /inject|prompt/i.test(event.kind)).length;
	const recoveryCount =
		status.evidence?.recoveries.length ??
		status.audit.filter((event) => /recover|retry|refusal|stall/i.test(event.kind)).length;
	const probe = status.probe;
	const auditTotal = status.audit.length;
	return (
		<div>
			<PageSection title="运行状态" description="当前执行环境中的主状态、会话覆盖与注入结果。">
				<DataList
					items={[
						{ label: "全局开关", value: status.enabled ? "已启用" : "已停用" },
						{ label: "当前档位", value: status.tier },
						{ label: "版本", value: status.version },
						{ label: "配置修订", value: status.configRev },
						{
							label: "会话",
							value: `${status.sessions.totalOverrides} 个覆盖 · 启用 ${status.sessions.enabled} · 停用 ${status.sessions.disabled}`,
						},
						{ label: "配置路径", value: status.configPath || "—" },
					]}
				/>
			</PageSection>
			<Rule />
			<PageSection title="提示词注入">
				<DataList
					items={[
						{ label: "稿 ID", value: status.promptId },
						{ label: "字符数", value: status.prompt.chars },
						{ label: "指纹", value: status.prompt.fingerprint },
						{ label: "注入序号", value: injectionPositionLabel(status.injectionOrder) },
						{
							label: "注入策略",
							value: status.injectionStrategy ?? "system.append",
						},
						{ label: "稿路径", value: status.prompt.path || "—" },
					]}
				/>
			</PageSection>
			<Rule />
			<PageSection title="探针与恢复">
				<DataList
					items={[
						{ label: "运行探针", value: probeLabel(probe) },
						{ label: "探针响应", value: probe?.latencyMs === undefined ? "—" : `${probe.latencyMs} ms` },
						{ label: "探针回显", value: probe?.echoedAt ? formatDateTime(probe.echoedAt) : "—" },
						{ label: "恢复开关", value: status.recovery.enabled ? "已启用" : "已停用" },
						{
							label: "恢复结果",
							value: `救回 ${status.recovery.recovered} · 耗尽 ${status.recovery.exhausted}`,
						},
						{ label: "最近判定", value: `${status.recovery.lastVerdict || "—"} · ${formatTime(status.recovery.lastAt)}` },
						{
							label: "活跃流",
							value: `${status.recovery.activeStreams} · 缓冲 ${status.recovery.bufferChars} 字符 · 重试上限 ${status.recovery.maxRetries}`,
						},
					]}
				/>
			</PageSection>
			<Rule />
			<PageSection title="证据计数">
				<DataList
					items={[
						{ label: "审计事件", value: auditTotal },
						{ label: "注入记录", value: injectionCount },
						{ label: "恢复记录", value: recoveryCount },
						{ label: "宿主文件", value: status.hostPolicy.officialFilesTouched ? "已改动" : "未改动" },
					]}
					columns={3}
				/>
				<div className="flex justify-end pt-3">
					<Button size="sm" disabled={refreshing} onClick={refresh}>
						{refreshing ? "刷新中" : "刷新状态"}
					</Button>
				</div>
			</PageSection>
			{(status.warnings.length > 0 || status.diagnostics.length > 0) && (
				<>
					<Rule />
					<PageSection title="诊断">
						<ul className="space-y-1 text-ui-11 leading-relaxed text-ink-dim">
							{status.warnings.map((warning) => (
								<li key={`warning:${warning}`} className="text-warn">
								{warning}
								</li>
							))}
							{status.diagnostics.map((diagnostic) => (
								<li key={`diagnostic:${diagnostic}`}>{diagnostic}</li>
							))}
						</ul>
					</PageSection>
				</>
			)}
		</div>
	);
});
