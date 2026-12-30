// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useQingLanStore } from "../../stores/qinglan";
import { initQingLanNavigation, useQingLanNavigation } from "../../stores/qinglan-navigation";
import { claimActivation } from "../../stores/session-navigation";
import type { QingLanClient } from "./client";
import { QingLanPage } from "./QingLanPage";

/** getStatus 永不 resolve：页面停在 LoadingState，这里只关心「打开就发请求」这条契约 */
function makeClient() {
	const never = () => new Promise<never>(() => {});
	const getStatus = vi.fn(never);
	const client: QingLanClient = {
		binding: "local",
		getStatus,
		updateConfig: never,
		action: never,
	};
	return { client, getStatus };
}

beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	useQingLanStore.getState().reset();
	useQingLanNavigation.setState({ open: false });
});

afterEach(() => {
	vi.unstubAllGlobals();
});

it("每次打开页面都发一次 qingLanGetStatus（关掉重开不复用上次状态）", async () => {
	const { client, getStatus } = makeClient();
	const host = document.createElement("div");
	const root = createRoot(host);

	await act(async () => useQingLanNavigation.getState().openPage());
	expect(useQingLanNavigation.getState().open).toBe(true);
	await act(async () => root.render(<QingLanPage client={client} />));
	expect(getStatus).toHaveBeenCalledTimes(1);
	expect(useQingLanStore.getState().loading).toBe(true);

	await act(async () => root.unmount());
	await act(async () => useQingLanNavigation.getState().closePage());
	await act(async () => useQingLanNavigation.getState().openPage());
	expect(useQingLanStore.getState().status).toBeNull();
	// 重新打开 = 页面上重新挂载一次（App 里是条件渲染），所以换一个 root 模拟再挂
	const secondRoot = createRoot(document.createElement("div"));
	await act(async () => secondRoot.render(<QingLanPage client={client} />));
	expect(getStatus).toHaveBeenCalledTimes(2);

	await act(async () => secondRoot.unmount());
});

it("自己打开的页面不会被自己的令牌关掉，但别的导航（切会话/计划页）会关掉它", async () => {
	const dispose = initQingLanNavigation();
	try {
		await act(async () => useQingLanNavigation.getState().openPage());
		await act(async () => Promise.resolve());
		expect(useQingLanNavigation.getState().open).toBe(true);

		await act(async () => {
			claimActivation();
		});
		expect(useQingLanNavigation.getState().open).toBe(false);
	} finally {
		dispose();
	}
});
