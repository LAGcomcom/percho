import { ARTEX_CHANNELS } from "@percho/shared";
import type { ArtexPlatformStore } from "../artex-platforms";
import { registerInvokeHandlers } from "./invoke";

/** ARTEX 多平台管理的桌面 IPC：平台配置与令牌只停留在主进程。 */
export function registerArtexIpc(store: ArtexPlatformStore): void {
	registerInvokeHandlers(ARTEX_CHANNELS, {
		artexListPlatforms: () => store.list(),
		artexSavePlatform: (request) => store.save(request),
		artexDeletePlatform: ({ id }) => store.delete(id),
		artexTestPlatform: (request) => store.test(request),
		artexRefreshPlatform: ({ id }) => store.refresh(id),
		artexPlatformDetail: (request) => store.detail(request),
		artexImportPlatforms: (request) => store.importPlatforms(request),
	});
}
