import type { QingLanConfig, QingLanConfigPatch, QingLanWashMode } from "@percho/shared";
import { memo } from "react";
import { Select } from "../ui/Select";
import type { QingLanWashStatus } from "./types";
import { AREA_CLASS, DataList, PageSection, Rule, ToggleRow } from "./shared";

const WASH_OPTIONS: ReadonlyArray<{ value: QingLanWashMode; label: string }> = [
	{ value: "off", label: "none · 关闭清洗" },
	{ value: "identity", label: "identity · 擦除身份" },
	{ value: "full", label: "full · 全量替换" },
];

export const WashTab = memo(function WashTab({
	config,
	wash,
	saving,
	savePatch,
}: {
	config: QingLanConfig;
	wash?: QingLanWashStatus;
	saving: boolean;
	savePatch: (patch: QingLanConfigPatch) => void;
}) {
	const preview = wash?.preview ?? "";
	return (
		<div>
			<PageSection
				title="身份清洗"
				description="清洗只作用于发送副本，不回写宿主文件；full 会重建完整上下文。"
			>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<span className="text-ui-13 text-ink-2">清洗模式</span>
					<Select
						value={config.washMode}
						options={WASH_OPTIONS}
						disabled={saving}
						ariaLabel="清洗模式"
						onChange={(value) => savePatch({ washMode: value as QingLanWashMode })}
						className="w-52 max-w-full"
					/>
				</div>
				<div className="mt-2">
					<ToggleRow
						title="清空上下文快照"
						hint="dropContexts：丢弃宿主拼接的旧上下文，仅保留当前系统段。"
						checked={config.washDropContexts}
						disabled={saving}
						onCheckedChange={(checked) => savePatch({ washDropContexts: checked })}
					/>
					<ToggleRow
						title="尾部强化提醒"
						hint="在发送副本末尾追加当前档位的短提醒。"
						checked={config.tailReminder}
						disabled={saving}
						onCheckedChange={(checked) => savePatch({ tailReminder: checked })}
					/>
				</div>
			</PageSection>
			<Rule />
			<PageSection title="装配观测">
				<DataList
					items={[
						{ label: "接管会话", value: wash?.sessions ?? "—" },
						{ label: "有效 / 空转", value: wash ? `${wash.washed} / ${wash.skipped}` : "—" },
						{ label: "清洗轮次", value: wash?.assemblies ?? "—" },
						{ label: "工具规范", value: wash?.toolsDoc === undefined ? "—" : wash.toolsDoc ? "已注入" : "未注入" },
						{ label: "保留段", value: wash?.kept?.join("、") || "—" },
						{ label: "删除段", value: wash?.dropped?.join("、") || "—" },
						{ label: "宿主补回", value: wash?.requiredBack?.join("、") || "—" },
					]}
				/>
			</PageSection>
			<Rule />
			<PageSection title="提示词预览" description="这里展示清洗后的最终注入片段，只读。">
				<textarea
					className={`${AREA_CLASS} min-h-48 font-mono text-ui-11`}
					readOnly
					aria-label="清洗后提示词预览"
					value={preview}
					placeholder="当前动作响应没有返回 preview 字段"
				/>
				{!preview && <p className="mt-2 text-ui-11 text-ink-faint">尚未收到当前环境的清洗预览。</p>}
			</PageSection>
		</div>
	);
});
