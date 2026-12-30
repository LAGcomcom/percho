import { create } from "zustand";
import {
	claimActivation,
	currentNavigationToken,
	currentUserIntentToken,
	noteUserIntent,
	subscribeNavigation,
} from "./session-navigation";

interface ArtexNavigationState {
	open: boolean;
	openPage: () => void;
	closePage: () => void;
}

/** Tokens claimed by the current ARTEX visit; any other navigation invalidates them. */
let owner = { activation: -1, intent: -1 };
const owns = () => owner.activation === currentNavigationToken() && owner.intent === currentUserIntentToken();

/** Window-local ARTEX workspace selection. Closing returns to the currently selected chat/channel. */
export const useArtexNavigation = create<ArtexNavigationState>((set, get) => ({
	open: false,
	openPage: () => {
		noteUserIntent();
		claimActivation();
		owner = { activation: currentNavigationToken(), intent: currentUserIntentToken() };
		if (get().open) return;
		set({ open: true });
	},
	closePage: () => set({ open: false }),
}));

/** Session/新会话/计划/频道等任何其它导航都会离开 ARTEX 工作区（与计划页同一套导航令牌）。 */
export function initArtexNavigation(): () => void {
	return subscribeNavigation(() => {
		queueMicrotask(() => {
			if (!owns() && useArtexNavigation.getState().open) useArtexNavigation.setState({ open: false });
		});
	});
}
