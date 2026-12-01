import { View } from "react-native";
import { useState } from "react";
import { SearchField } from "@/components/custom/search-field";
import Animated from "react-native-reanimated";

import { CreateTagBubble } from "@/components/custom/create-tag-dialog";
import { TagShelf } from "@/components/custom/tag-shelf";
import { Text } from "@/components/ui/text";
import { useUserTags } from "@/lib/routes/tags";
import { useScreenOverlayInsets } from "@/lib/screen-overlay";
import { useScreenScroll } from "@/lib/screen-scroll";
import { ScreenScrollMarker } from "@/lib/screen-scroll-marker";

/**
 * Every tag the user has, as artwork tiles that open the tag's songs. Fetches its own
 * tags rather than taking them as props, because its only caller is the Tags
 * library sheet. SWR dedupes against anyone else reading the same list.
 */
export function TagsView() {
    const [filterText, setFilterText] = useState("");
    const { userTagsLoading: isLoading, userTagsErr: error } = useUserTags();
    // The create-tag bubble floats over this list, and so do both bottom bars.
    const { listBottomInset } = useScreenOverlayInsets();
    const scroll = useScreenScroll();

    return (
        <View className="flex-1">
            <ScreenScrollMarker>
                <Animated.ScrollView
                    {...scroll}
                    className="flex-1"
                    // One source for the content padding. Splitting it across
                    // `contentContainerClassName` and `contentContainerStyle`
                    // leaves two things to keep in sync for no gain.
                    contentContainerStyle={[
                        {
                            paddingTop: 16,
                            paddingBottom: listBottomInset,
                        },
                        scroll.contentContainerStyle,
                    ]}
                    showsVerticalScrollIndicator={false}
                    keyboardShouldPersistTaps="handled"
                >
                    <View className="px-5">
                        <SearchField
                            value={filterText}
                            onChangeText={setFilterText}
                            placeholder="Search tags"
                        />
                    </View>

                    {error ? (
                        <Text className="mb-3 px-5 text-sm text-destructive">
                            {JSON.stringify(error)}
                        </Text>
                    ) : null}

                    {isLoading ? (
                        <Text className="px-5 text-lg text-muted-foreground">
                            Loading...
                        </Text>
                    ) : (
                        <TagShelf showHeading={false} filterText={filterText} />
                    )}
                </Animated.ScrollView>
            </ScreenScrollMarker>

            <CreateTagBubble />
        </View>
    );
}
