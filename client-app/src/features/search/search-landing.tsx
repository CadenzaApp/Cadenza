import { useRouter, type Href } from "expo-router";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import type { LibraryCategory } from "@/features/library/categories";
import { useScreenOverlayInsets } from "@/lib/screen-overlay";
import { useScreenScroll } from "@/lib/screen-scroll";
import { ScreenScrollMarker } from "@/lib/screen-scroll-marker";

import { PlaylistsShelf, QueriesShelf, TagsShelf } from "./search-shelves";

/**
 * Extra room under the last shelf, past the usual list inset. Without it the
 * Playlists page dots sat behind the tab bar (and the player over it) even
 * when scrolled to the end.
 */
const LANDING_BOTTOM_EXTRA = 80;

/**
 * The Search tab before you tap the field. Apple fills this with browse
 * categories; we fill it with the user's own things: tags, saved queries, and
 * playlists, each a shelf whose heading opens its Library page on the Search
 * stack (`/search/library/:kind`), so back returns here. Recents belong to
 * the focused state, the same way Apple's do.
 */
export function SearchLanding() {
    const router = useRouter();
    const scroll = useScreenScroll();
    const { listBottomInset } = useScreenOverlayInsets();
    const openAll = (kind: LibraryCategory) => () =>
        router.push(`/search/library/${kind}` as Href);

    return (
        <ScreenScrollMarker>
            <Animated.ScrollView
                {...scroll}
                className="flex-1"
                contentContainerStyle={[
                    { paddingBottom: listBottomInset + LANDING_BOTTOM_EXTRA },
                    scroll.contentContainerStyle,
                ]}
                showsVerticalScrollIndicator={false}
            >
                <View className="gap-8 pt-4">
                    <TagsShelf onOpenAll={openAll("tag")} />
                    <QueriesShelf onOpenAll={openAll("query")} />
                    <PlaylistsShelf onOpenAll={openAll("playlist")} />
                </View>
            </Animated.ScrollView>
        </ScreenScrollMarker>
    );
}
