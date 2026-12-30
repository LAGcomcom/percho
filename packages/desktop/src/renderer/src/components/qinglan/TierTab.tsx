import type { QingLanConfigPatch, QingLanTier } from "@percho/shared";
import { memo } from "react";
import { DataList, PageSection } from "./shared";

const TIERS: ReadonlyArray<{
	id: QingLanTier;
	label: string;
	name: string;
	description: string;
}> = [
	{
		id: "lite",
		label: "L1",
		name: "轻量",
		description: "保留更多宿主上下文，适合短任务与低预算回合。",
	},
	{
		id: "standard",
		label: "L2",
		name: "标准",
		description: "完整主稿、尾注与恢复链，日常工作的默认档。",
	},
	{
		id: "extreme",
		label: "L3",
		name: "极限",
		description: "最高优先级与最强约束，上下文占用也最高。",
	},
];

export const TierTab = memo(function TierTab({
	tier,
	injectionOrder,
	saving,
	savePatch,
}: {
	tier: QingLanTier;
	injectionOrder: number;
	saving: boolean;
	savePatch: (patch: QingLanConfigPatch) => void;
}) {
	return (
		<div>
			<PageSection
				title="工作档位"
				description="选择后立即保存到当前执行环境；变更从下一回合开始生效。"
			>
				<div className="grid min-w-0 grid-cols-1 gap-2 md:grid-cols-3">
					{TIERS.map((item) => {
						const selected = item.id === tier;
						return (
							<button
								key={item.id}
								type="button"
								aria-pressed={selected}
								disabled={saving}
								className={`min-w-0 rounded-lg border p-4 text-left outline-none transition-colors focus-visible:border-ink-faint disabled:cursor-not-allowed disabled:opacity-60 ${
									selected
										? "border-ink-faint bg-hover text-ink"
										: "border-border bg-surface text-ink-2 hover:border-border-strong hover:bg-hover"
								}`}
								onClick={() => savePatch({ tier: item.id })}
							>
								<span className="flex items-baseline gap-2">
									<span className="text-ui-18 font-semibold tabular-nums">{item.label}</span>
									<span className="text-ui-13 font-medium">{item.name}</span>
									{selected && <span className="ml-auto text-ui-11 text-ink-faint">当前</span>}
								</span>
								<span className="mt-2 block text-ui-11 leading-relaxed text-ink-faint">{item.description}</span>
							</button>
						);
					})}
				</div>
			</PageSection>
			<PageSection title="生效条件">
				<DataList
					items={[
						{ label: "当前档位", value: tier },
						{ label: "注入序号", value: injectionOrder },
						{ label: "保存状态", value: saving ? "正在写入" : "已同步" },
						{ label: "生效时点", value: "下一回合" },
					]}
				/>
			</PageSection>
		</div>
	);
});
