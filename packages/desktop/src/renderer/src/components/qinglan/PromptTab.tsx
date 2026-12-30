import type { QingLanConfig, QingLanConfigPatch } from "@percho/shared";
import { memo, useEffect, useState } from "react";
import { Button } from "../ui/Button";
import type { QingLanStatusView } from "./types";
import { AREA_CLASS, DataList, PageSection, Rule, configString } from "./shared";

export const PromptTab = memo(function PromptTab({
	status,
	config,
	saving,
	savePatch,
}: {
	status: QingLanStatusView;
	config: QingLanConfig;
	saving: boolean;
	savePatch: (patch: QingLanConfigPatch) => void;
}) {
	const storedMain = configString(config, "mainPrompt", status.prompt.main ?? "");
	const storedTail = configString(config, "tailPrompt", status.prompt.tail ?? "");
	const [main, setMain] = useState(storedMain);
	const [tail, setTail] = useState(storedTail);

	useEffect(() => {
		setMain(storedMain);
		setTail(storedTail);
	}, [storedMain, storedTail]);

	const dirty = main !== storedMain || tail !== storedTail;
	return (
		<div>
			<PageSection title="生效稿" description="只展示当前执行环境返回的真实稿元数据与预览。">
				<DataList
					items={[
						{ label: "稿 ID", value: config.promptId },
						{ label: "标题", value: status.prompt.label },
						{ label: "字符数", value: status.prompt.chars },
						{ label: "指纹", value: status.prompt.fingerprint },
						{ label: "锚点路径", value: status.prompt.anchorPath ?? status.prompt.path ?? "—" },
					]}
				/>
			</PageSection>
			<Rule />
			<PageSection title="主稿">
				<textarea
					aria-label="主稿"
					className={`${AREA_CLASS} min-h-64 font-mono text-ui-11`}
					value={main}
					onChange={(event) => setMain(event.currentTarget.value)}
					placeholder="适配器未返回可编辑主稿"
				/>
			</PageSection>
			<PageSection title="尾注">
				<textarea
					aria-label="尾注"
					className={`${AREA_CLASS} min-h-32 font-mono text-ui-11`}
					value={tail}
					onChange={(event) => setTail(event.currentTarget.value)}
					placeholder="适配器未返回可编辑尾注"
				/>
				<div className="mt-2 flex justify-end">
					<Button
						variant="primary"
						size="sm"
						disabled={!dirty || saving}
						onClick={() => savePatch({ mainPrompt: main, tailPrompt: tail })}
					>
						{saving ? "保存中" : "保存提示词"}
					</Button>
				</div>
			</PageSection>
			<Rule />
			<PageSection title="最终系统段预览">
				<textarea
					aria-label="最终系统段预览"
					readOnly
					className={`${AREA_CLASS} min-h-64 font-mono text-ui-11`}
					value={status.prompt.finalSystemSegment ?? ""}
					placeholder="当前适配器未返回最终系统段预览"
				/>
			</PageSection>
		</div>
	);
});
