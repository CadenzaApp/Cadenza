import { useIsFocused, useNavigationState } from "expo-router/react-navigation";
import { useRootNavigationState, useSegments, useRoute } from "expo-router";
import {
    createContext,
    createElement,
    useCallback,
    useContext,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react";
import {
    Keyboard,
    Platform,
    useWindowDimensions,
    type View,
} from "react-native";
import {
    useSafeAreaFrame,
    useSafeAreaInsets,
} from "react-native-safe-area-context";

import { BottomSelectionOverlayProvider } from "./bottom-selection-overlay";
import {
    PlayerPresentationProvider,
    usePlayerPresentation,
    useNativePlayerHandoff,
} from "./player-presentation";
import { usePlaybackTrackState } from "./playback";
import {
    calculateScreenOverlayInsets,
    bottomActionPlacement,
    playerHostIsActive,
    baseRouteUnderSheets,
    nativePlayerAccessoryEnabled,
    bottomRowRestingBottom,
    OVERLAY_GAP,
    PLAYER_ROW_GAP,
    PLAYER_CONTROL_SIZE,
    PLAYER_SIDE_INSET,
    rightOffsetOverSearch,
} from "./screen-overlay-geometry";
export {
    COMPACT_PLAYER_HEIGHT,
    FLOATING_ACTION_SIZE,
} from "./screen-overlay-geometry";

/** iOS 26 and up: the floating glass tab bar, with Search as its own circle. */
export const GLASS_TAB_BAR =
    Platform.OS === "ios" &&
    Number.parseInt(String(Platform.Version), 10) >= 26;

/**
 * Where a screen's own bottom action floats from the right: centered over
 * Search on the glass tab bar, else at the player's side inset.
 */
export const BOTTOM_ACTION_RIGHT_OFFSET = GLASS_TAB_BAR
    ? rightOffsetOverSearch(PLAYER_CONTROL_SIZE)
    : PLAYER_SIDE_INSET;

/** The tab bar's height as the bottom row clears it. */
export const NATIVE_TAB_BAR_HEIGHT = Platform.select({
    ios: 49,
    android: 80,
    default: 60,
}) as number;

/**
 * Root segments presented as a sheet over the tabs rather than as a screen of
 * their own. A sheet is a native surface over the whole app. The bars stay
 * mounted under it so they are ready as dismissal begins. Appearance stacks
 * from Account and keeps that same modal context.
 */
const SHEET_SEGMENTS = new Set([
    "account",
    "assistant",
    "assistant-activity",
    "appearance",
    "player",
    "library-categories",
    "add-to-playlist",
]);

export type BottomRowAction = {
    expanded: boolean;
    icon: "add" | "create-outline" | "funnel" | "funnel-outline";
    accessibilityLabel: string;
    onPress: () => void;
};

type BottomBarVisibility = {
    rowAction: BottomRowAction | null;
    setRowAction: (token: string, action: BottomRowAction | null) => void;
    suppressed: boolean;
    setSuppressed: (token: string, suppressed: boolean) => void;
    /** How far the assistant button sits raised over the screen's own control, or 0. */
    assistantLift: number;
    setAssistantLift: (token: string, lift: number) => void;
    /**
     * Where, in window points from the top, the bottom row's controls rest
     * their bottom edge right now, or null before the host has measured it.
     */
    bottomRowRest: number | null;
    setBottomRowRest: (rest: number | null) => void;
};

const NativePlayerAccessoryContext = createContext(false);

const BottomBarVisibilityContext = createContext<BottomBarVisibility | null>(
    null,
);

/**
 * Whether the software keyboard is up.
 *
 * iOS gets the `Will` events so the bars start leaving on the same frame the
 * keyboard starts arriving. Android only fires the `Did` pair.
 */
function useKeyboardVisible() {
    const [visible, setVisible] = useState(false);

    useEffect(() => {
        const ios = Platform.OS === "ios";
        const shown = Keyboard.addListener(
            ios ? "keyboardWillShow" : "keyboardDidShow",
            () => setVisible(true),
        );
        const hidden = Keyboard.addListener(
            ios ? "keyboardWillHide" : "keyboardDidHide",
            () => setVisible(false),
        );
        return () => {
            shown.remove();
            hidden.remove();
        };
    }, []);

    return visible;
}

/**
 * Shares visibility exceptions for the two bottom bars.
 *
 * A raised keyboard is one for every screen at once, so it is handled here
 * rather than by a token: the bars would otherwise sit on top of the keyboard
 * or shove the focused field around. Everything else, such as focused search,
 * registers its own token.
 */
export function BottomBarVisibilityProvider({
    children,
}: {
    children: ReactNode;
}) {
    const keyboardVisible = useKeyboardVisible();
    const [rowActions, setRowActions] = useState<
        ReadonlyMap<string, BottomRowAction>
    >(() => new Map());
    const setRowAction = useCallback(
        (token: string, action: BottomRowAction | null) => {
            setRowActions((current) => {
                if ((current.get(token) ?? null) === action) return current;
                const next = new Map(current);
                if (action) next.set(token, action);
                else next.delete(token);
                return next;
            });
        },
        [],
    );
    const [tokens, setTokens] = useState<ReadonlySet<string>>(() => new Set());
    const setSuppressed = useCallback((token: string, suppressed: boolean) => {
        setTokens((current) => {
            if (current.has(token) === suppressed) return current;

            const next = new Set(current);
            if (suppressed) next.add(token);
            else next.delete(token);
            return next;
        });
    }, []);
    const [lifts, setLifts] = useState<ReadonlyMap<string, number>>(
        () => new Map(),
    );
    const setAssistantLift = useCallback((token: string, lift: number) => {
        setLifts((current) => {
            if ((current.get(token) ?? 0) === lift) return current;
            const next = new Map(current);
            if (lift > 0) next.set(token, lift);
            else next.delete(token);
            return next;
        });
    }, []);
    const [bottomRowRest, setBottomRowRest] = useState<number | null>(null);
    const value = useMemo(
        () => ({
            rowAction: Array.from(rowActions.values()).at(-1) ?? null,
            setRowAction,
            suppressed: keyboardVisible || tokens.size > 0,
            setSuppressed,
            assistantLift: Math.max(0, ...lifts.values()),
            setAssistantLift,
            bottomRowRest,
            setBottomRowRest,
        }),
        [
            keyboardVisible,
            setSuppressed,
            tokens,
            rowActions,
            setRowAction,
            lifts,
            setAssistantLift,
            bottomRowRest,
        ],
    );

    return createElement(
        BottomBarVisibilityContext.Provider,
        { value },
        createElement(
            BottomSelectionOverlayProvider,
            null,
            createElement(
                PlayerPresentationProvider,
                null,
                createElement(NativePlayerAccessoryProvider, null, children),
            ),
        ),
    );
}

/** The source owns its sheet; the shared host owns placement and visibility. */
export function useBottomRowActionButton(action: BottomRowAction) {
    const focused = useIsFocused();
    const { bottomControlRowAvailable } = useScreenOverlayInsets();
    const hidden = useBottomBarsHidden();
    const placement = bottomActionPlacement(
        bottomControlRowAvailable,
        hidden,
        focused,
    );
    const setAction = useContext(BottomBarVisibilityContext)?.setRowAction;
    const token = useId();
    useLayoutEffect(() => {
        setAction?.(token, placement === "shared" ? action : null);
        return () => setAction?.(token, null);
    }, [setAction, token, action, placement]);
    return placement === "local";
}

export function useBottomRowAction() {
    return useContext(BottomBarVisibilityContext)?.rowAction ?? null;
}

/**
 * Raises the bottom row's assistant button by `lift`, so it sits above the
 * caller's own control at the row's right end instead of beside it. Pass the
 * control's height plus `PLAYER_ROW_GAP` for the same gap the row keeps over
 * the player, or 0 to leave the button where it is. Only while the calling
 * screen is focused, so leaving it puts the button back. The advanced query
 * builder uses it to stack the assistant over its results button and keep
 * undo and redo on the bottom row.
 */
export function useRaiseAssistantButton(lift: number) {
    const focused = useIsFocused();
    const setLift = useContext(BottomBarVisibilityContext)?.setAssistantLift;
    const token = useId();
    const active = focused ? lift : 0;
    useLayoutEffect(() => {
        if (!setLift) return;
        setLift(token, active);
        return () => setLift(token, 0);
    }, [setLift, token, active]);
}

/** The host's setter for `bottomRowRest`. */
export function useSetBottomRowRest() {
    return useContext(BottomBarVisibilityContext)?.setBottomRowRest ?? null;
}

/** How far a focused screen asked for the assistant button raised, or 0. */
export function useAssistantLift() {
    return useContext(BottomBarVisibilityContext)?.assistantLift ?? 0;
}

/** Hides both bottom bars while this caller's condition is true. */
export function useSuppressBottomBars(suppressed: boolean) {
    const visibility = useContext(BottomBarVisibilityContext);
    const token = useId();
    const setSuppressed = visibility?.setSuppressed;
    useLayoutEffect(() => {
        if (!setSuppressed) return;
        setSuppressed(token, suppressed);
        return () => setSuppressed(token, false);
    }, [setSuppressed, suppressed, token]);

    if (!visibility) {
        throw new Error(
            "useSuppressBottomBars must run inside BottomBarVisibilityProvider",
        );
    }
}

/** Whether an in-place state, such as focused Search, hides the bottom bars. */
export function useBottomBarsHidden() {
    const visibility = useContext(BottomBarVisibilityContext);

    if (!visibility) {
        throw new Error(
            "useBottomBarsHidden must run inside BottomBarVisibilityProvider",
        );
    }

    // Native sheets already cover the tab navigator. Keeping it mounted below
    // them makes it visible on the first frame of the dismissal transition.
    return visibility.suppressed;
}

/**
 * True for content rendered inside a presented sheet. A sheet is its own
 * surface: the tab bar and the compact player do not render over it, so its
 * content owes them nothing. `DetailScreen` sets it for a sheet presentation.
 */
export const InsideSheetContext = createContext(false);
/**
 * The root segment of the screen a user is actually looking at. A sheet is
 * presented over that screen rather than replacing it, so it must not change
 * how anything underneath is laid out.
 */
export function useBaseRouteSegment() {
    const segments = useSegments();
    const navigationState = useRootNavigationState();
    const rootSegment = segments[0];

    if (rootSegment === undefined || !SHEET_SEGMENTS.has(rootSegment)) {
        return rootSegment;
    }

    // The sheet is the top of the root stack, so the screen it covers is the
    // entry directly beneath it. Route names are paths, segments are not.
    const routes = navigationState?.routes ?? [];
    return baseRouteUnderSheets(
        routes,
        navigationState?.index ?? routes.length - 1,
        SHEET_SEGMENTS,
    );
}

/**
 * Whether this screen was pushed onto its stack, rather than being the stack's
 * first screen. A pushed screen has an open transition to wait for.
 */
export function useIsPushedScreen() {
    const route = useRoute();
    return useNavigationState((state) => state.routes[0]?.key !== route.key);
}

/** Keep foreground chrome alive underneath native sheets during dismissal. */
export function usePlayerHostActive() {
    const focused = useIsFocused();
    const route = useRoute();
    const state = useRootNavigationState();
    return playerHostIsActive(
        focused,
        route.key,
        state?.routes ?? [],
        state?.index,
    );
}

/** Expanded playback docks while auxiliary controls float above it. */
function useWantsNativePlayerAccessory() {
    const { activeTrack, isPlayerCollapsed } = usePlaybackTrackState();
    const rootSegment = useBaseRouteSegment();
    const insideSheet = useContext(InsideSheetContext);
    return nativePlayerAccessoryEnabled({
        supported: GLASS_TAB_BAR,
        inTabs: !insideSheet && rootSegment === "(tabs)",
        hasTrack: activeTrack != null,
        collapsed: isPlayerCollapsed,
    });
}

/** The floating expansion finishes before UIKit inserts the native accessory. */
function NativePlayerAccessoryProvider({ children }: { children: ReactNode }) {
    const wanted = useWantsNativePlayerAccessory();
    const { inFlight, nativePresented, entrancePending } =
        usePlayerPresentation();
    const ready = useNativePlayerHandoff(wanted, inFlight);
    // Completion gates insertion, never an accessory that already owns a drag.
    const enabled = wanted && !entrancePending && (ready || nativePresented);
    return createElement(
        NativePlayerAccessoryContext.Provider,
        { value: enabled },
        children,
    );
}

export function useNativePlayerAccessoryEnabled() {
    return useContext(NativePlayerAccessoryContext);
}

/**
 * Extra insets for app-owned overlays. Native tabs inset scrolling content on
 * their own; absolute controls still need a conservative chrome footprint.
 */
export function useScreenOverlayInsets() {
    const { activeTrack } = usePlaybackTrackState();
    const insets = useSafeAreaInsets();
    const rootSegment = useBaseRouteSegment();
    const insideSheet = useContext(InsideSheetContext);
    const hidden = useBottomBarsHidden();
    const inNativeTabs = !insideSheet && rootSegment === "(tabs)";
    const bottomBarsVisible = inNativeTabs && !hidden;
    const bottomControlRowAvailable = inNativeTabs;
    const bottomControlRowVisible = !hidden && bottomControlRowAvailable;
    const compactPlayerVisible = activeTrack != null && bottomControlRowVisible;
    const nativePlayerAccessory =
        useNativePlayerAccessoryEnabled() && inNativeTabs;

    return {
        bottomControlRowAvailable,
        bottomControlRowVisible,
        nativePlayerAccessory,
        ...calculateScreenOverlayInsets({
            safeAreaBottom: insets.bottom,
            nativeTabBarHeight: NATIVE_TAB_BAR_HEIGHT,
            bottomBarsVisible,
            compactPlayerVisible,
            nativePlayerAccessory,
            tabContentAboveTabBar: inNativeTabs && Platform.OS === "android",
        }),
    };
}

/**
 * How far a view's bottom edge sits above the window's, measured on layout,
 * while `measuring`. Put `ref` and `onLayout` on the view.
 */
function useGapToWindowBottom(measuring: boolean) {
    const frame = useSafeAreaFrame();
    const ref = useRef<View>(null);
    const [gap, setGap] = useState<number | null>(null);
    const onLayout = useCallback(() => {
        ref.current?.measureInWindow((_x, y, _width, height) => {
            setGap(frame.y + frame.height - (y + height));
        });
    }, [frame.height, frame.y]);
    return { ref, onLayout, gap: measuring ? gap : null };
}

/**
 * `floatingActionBottom` for an absolute control, checked against where its
 * container really ends. Android usually ends a tab's screen at the tab bar,
 * which the inset assumes, but a screen pushed inside a tab's stack, like
 * Library Songs, can run on under the bar, and a control placed for the first
 * kind sits hidden behind the bar, or behind the player once one plays.
 *
 * While `measuring`, put `measureRef` and `onMeasureLayout` on a view that
 * fills the control's container. When that
 * container reaches the bottom of the window, the control clears the tab bar
 * and the player itself. Anywhere else this is `floatingActionBottom` as is.
 */
export function useMeasuredFloatingActionBottom() {
    const insets = useScreenOverlayInsets();
    const measuring = Platform.OS === "android" && insets.bottomBarsVisible;
    const { ref, onLayout, gap } = useGapToWindowBottom(measuring);
    const reachesBottom = gap !== null && gap < NATIVE_TAB_BAR_HEIGHT / 2;

    return {
        bottom: reachesBottom
            ? insets.playerBottomInset + OVERLAY_GAP
            : insets.floatingActionBottom,
        /** Whether to render the measuring view at all. */
        measuring,
        measureRef: ref,
        onMeasureLayout: onLayout,
    };
}

/**
 * `bottom` for a control that sits on the bottom row itself, the way the
 * advanced query builder's undo and results row does: its bottom edge where
 * the row's own controls rest, a gap over the player bar, or over the tab bar
 * with no player. The media player host publishes that spot as it moves, so
 * this follows the player rather than guessing at it. Put `measureRef` and
 * `onMeasureLayout` on a view that fills the control's container.
 */
export function useBottomRowAnchor() {
    const insets = useSafeAreaInsets();
    const window = useWindowDimensions();
    const rest = useContext(BottomBarVisibilityContext)?.bottomRowRest ?? null;
    const ref = useRef<View>(null);
    // the container's bottom edge, in window points from the top
    const [containerBottom, setContainerBottom] = useState<number | null>(null);
    const onLayout = useCallback(() => {
        ref.current?.measureInWindow((_x, y, _width, height) => {
            if (height > 0) setContainerBottom(y + height);
        });
    }, []);
    const end = containerBottom ?? window.height;
    // until the host reports, where it rests with no player
    const bottom =
        rest != null
            ? end - rest
            : bottomRowRestingBottom({
                  safeAreaBottom: insets.bottom,
                  tabBarHeight: NATIVE_TAB_BAR_HEIGHT,
                  playerHeight: null,
              }) -
              (window.height - end);

    return {
        bottom: Math.max(PLAYER_ROW_GAP, bottom),
        measureRef: ref,
        onMeasureLayout: onLayout,
    };
}

/**
 * `contentBottomInset` for a tab screen's scroller, checked against where the
 * screen really ends, for the same reason as `useMeasuredFloatingActionBottom`:
 * on Android a screen that runs on under the tab bar hid its last rows behind
 * the bar. There the padding covers the tab bar, the system inset, and the
 * player, less however far above the window's bottom the screen already ends.
 * iOS, and anywhere the bars are hidden, get `contentBottomInset` as is.
 *
 * Put `measureRef` and `onMeasureLayout` on the view the scroller fills.
 */
export function useMeasuredContentBottomInset() {
    const insets = useScreenOverlayInsets();
    const measuring = Platform.OS === "android" && insets.bottomBarsVisible;
    const { ref, onLayout, gap } = useGapToWindowBottom(measuring);

    return {
        contentBottomInset:
            gap === null
                ? insets.contentBottomInset
                : Math.max(
                      insets.contentBottomInset,
                      insets.playerBottomInset + OVERLAY_GAP - gap,
                  ),
        measureRef: ref,
        onMeasureLayout: onLayout,
    };
}
