import type {
	ArtexImportPlatformsRequest,
	ArtexImportPlatformsResult,
	ArtexPlatform,
	ArtexPlatformDetailRequest,
	ArtexPlatformDetailResult,
	ArtexSavePlatformRequest,
	ArtexTestPlatformRequest,
	ArtexTestResult,
} from "@percho/shared";
import { getPi } from "../../api";

/** ARTEX 管理页的桌面端 API 封装（平台配置与凭据只在主进程）。 */
export interface ArtexClient {
	listPlatforms(): Promise<ArtexPlatform[]>;
	savePlatform(request: ArtexSavePlatformRequest): Promise<ArtexPlatform>;
	deletePlatform(id: string): Promise<boolean>;
	testPlatform(request: ArtexTestPlatformRequest): Promise<ArtexTestResult>;
	refreshPlatform(id: string): Promise<ArtexTestResult>;
	platformDetail(request: ArtexPlatformDetailRequest): Promise<ArtexPlatformDetailResult>;
	importPlatforms(request: ArtexImportPlatformsRequest): Promise<ArtexImportPlatformsResult>;
}

export function createDesktopArtexClient(): ArtexClient {
	const pi = getPi();
	return {
		listPlatforms: () => pi.artexListPlatforms(),
		savePlatform: (request) => pi.artexSavePlatform(request),
		deletePlatform: (id) => pi.artexDeletePlatform({ id }),
		testPlatform: (request) => pi.artexTestPlatform(request),
		refreshPlatform: (id) => pi.artexRefreshPlatform({ id }),
		platformDetail: (request) => pi.artexPlatformDetail(request),
		importPlatforms: (request) => pi.artexImportPlatforms(request),
	};
}
