import { memo } from "react";
import type { QingLanStatusView } from "./types";
import { DataList, EmptyState, PageSection, Rule, formatDateTime } from "./shared";

export const AboutTab = memo(function AboutTab({ status }: { status: QingLanStatusView }) {
	const stream = status.eventStream;
	const license = status.license;
	return (
		<div>
			<PageSection title="QingLanPierce" description="Percho 原生工作区运行时信息。">
				<DataList
					items={[
						{ label: "版本", value: status.version },
						{ label: "数据目录", value: status.dataDir || "—" },
						{ label: "配置", value: status.configPath || "—" },
						{ label: "审计", value: status.auditPath || "—" },
						{ label: "提示词目录", value: status.promptsDir || "—" },
						{ label: "配置修订", value: status.configRev },
					]}
				/>
			</PageSection>
			<Rule />
			<PageSection title="事件与流门诊断">
				{stream ? (
					<DataList
						items={[
							{ label: "连接", value: stream.state },
							{ label: "传输", value: stream.transport },
							{ label: "订阅", value: stream.subscriptions },
							{ label: "丢弃", value: stream.dropped },
							{ label: "最近事件", value: formatDateTime(stream.lastEventAt) },
							{ label: "说明", value: stream.detail ?? "—" },
						]}
					/>
				) : (
					<EmptyState>当前状态响应未包含事件流诊断。</EmptyState>
				)}
			</PageSection>
			<Rule />
			<PageSection title="许可">
				<DataList
					items={[
						{ label: "名称", value: license?.name ?? "QingLanPierce" },
						{ label: "SPDX", value: license?.spdx ?? "MIT" },
						{ label: "来源", value: license?.source ?? "bundled notice" },
					]}
				/>
				{status.warnings.length > 0 && (
					<ul className="mt-3 space-y-1 text-ui-11 text-warn">
						{status.warnings.map((warning) => (
							<li key={warning}>{warning}</li>
						))}
					</ul>
				)}
			</PageSection>
		</div>
	);
});
