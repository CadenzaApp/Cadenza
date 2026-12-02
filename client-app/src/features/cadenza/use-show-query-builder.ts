import { useNavigationContainerRef, useRouter } from "expo-router";
import {
    CommonActions,
    type NavigationState,
    type PartialState,
} from "expo-router/react-navigation";
import { useCallback } from "react";

type AnyState = NavigationState | PartialState<NavigationState>;

/**
 * The Cadenza tab's stack, when it has been opened, found anywhere in the
 * navigation tree. A sheet (the assistant) can be the focused route while
 * this runs, so the tabs are not always on the focused path.
 */
function cadenzaStack(state: AnyState | undefined): NavigationState | null {
    if (!state) return null;
    if (state.routeNames?.includes("(cadenza)")) {
        const stack = state.routes.find(
            (route) => route.name === "(cadenza)",
        )?.state;
        return stack && stack.stale === false
            ? (stack as NavigationState)
            : null;
    }
    for (const route of state.routes) {
        const found = cadenzaStack(route.state);
        if (found) return found;
    }
    return null;
}

/**
 * Shows the query builder: closes anything open over it in the Cadenza tab
 * (query results, say), closes a sheet if one is up, and switches to the
 * tab. Call it after loading a query into the drafts, so the builder is what
 * shows. Results asked for with `requestQueryResults` then open over it, and
 * Back from them lands on the builder.
 */
export function useShowQueryBuilder() {
    const router = useRouter();
    const container = useNavigationContainerRef();

    return useCallback(() => {
        const stack = container.isReady()
            ? cadenzaStack(container.getRootState())
            : null;
        if (stack && stack.routes.length > 1) {
            container.dispatch({
                ...CommonActions.reset({
                    ...stack,
                    routes: stack.routes.slice(0, 1),
                    index: 0,
                }),
                target: stack.key,
            });
        }
        // the same way `open_screen` switches tabs
        if (router.canDismiss()) router.dismiss();
        router.navigate("/cadenza");
    }, [container, router]);
}
