import Ionicons from "@expo/vector-icons/Ionicons";
import { useNavigation } from "expo-router";
import { useTheme } from "expo-router/react-navigation";
import { useLayoutEffect } from "react";
import { View } from "react-native";

import { GatedFeature } from "@/features/account/gated-feature";
import { GlassIconButton } from "@/components/ui/glass-icon-button";
import type { LibraryCategory } from "@/features/library/categories";
import { CategoryRow } from "@/features/library/category-row";
import { useLibraryCategories } from "@/features/library/library-categories";
import { RecentlyListenedGrid } from "@/features/library/recently-listened";
import { useOpenScreen } from "@/lib/open-screen";

/**
 * The library index. A row per enabled category, then recent listening.
 * Tapping a row opens that category as a sheet; the top rail button opens the
 * sheet that picks which rows appear.
 */
export default function LibraryScreen() {
    const { enabled } = useLibraryCategories();
    const navigation = useNavigation();
    const openScreen = useOpenScreen();
    const { colors } = useTheme();

    useLayoutEffect(() => {
        navigation.setOptions({
            headerRight: () => (
                <GlassIconButton
                    accessibilityLabel="Choose what shows in your library"
                    onPress={() => openScreen("/library-categories")}
                >
                    <Ionicons
                        name="list-outline"
                        size={20}
                        color={colors.text}
                    />
                </GlassIconButton>
            ),
        });
    }, [navigation, openScreen, colors.text]);

    function openCategory(category: LibraryCategory) {
        openScreen({
            pathname: "/library/category/[kind]",
            params: { kind: category },
        });
    }

    return (
        <GatedFeature feature="library">
            <RecentlyListenedGrid
                header={
                    <View className="px-6">
                        {enabled.map((category) => (
                            <CategoryRow
                                key={category}
                                category={category}
                                onPress={openCategory}
                            />
                        ))}
                    </View>
                }
            />
        </GatedFeature>
    );
}
