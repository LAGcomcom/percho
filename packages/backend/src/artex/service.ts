import { ArtexClient } from "./client";
import {
	type ArtexPlatformProvider,
	type ArtexPlatformResolution,
	type ArtexPlatformRuntime,
	resolveArtexPlatform,
} from "./platforms";

export interface ArtexServiceDeps {
	/** 平台与凭据来源；桌面端由主进程 safeStorage 仓库注入。未注入时视为未配置平台。 */
	provider?: ArtexPlatformProvider;
}

/** ARTEX 多平台服务：平台解析 + 按平台创建 HTTP 客户端。 */
export class ArtexService {
	private readonly provider?: ArtexPlatformProvider;

	constructor(deps: ArtexServiceDeps = {}) {
		this.provider = deps.provider;
	}

	async platforms(): Promise<ArtexPlatformRuntime[]> {
		if (!this.provider) return [];
		try {
			const list = await this.provider.list();
			return Array.isArray(list) ? list : [];
		} catch {
			return [];
		}
	}

	async enabledPlatforms(): Promise<ArtexPlatformRuntime[]> {
		return (await this.platforms()).filter((platform) => platform.enabled);
	}

	async resolve(input: { explicit?: string; messageText?: string }): Promise<ArtexPlatformResolution> {
		return resolveArtexPlatform(await this.platforms(), input);
	}

	client(platform: ArtexPlatformRuntime): ArtexClient {
		return new ArtexClient({ baseUrl: platform.baseUrl, token: platform.token });
	}
}
