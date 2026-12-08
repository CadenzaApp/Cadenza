import Ionicons from "@expo/vector-icons/Ionicons";
import { BlurTargetView, BlurView } from "expo-blur";
import { useRef } from "react";
import { Platform, StyleSheet, View, type ViewProps } from "react-native";

import { Text } from "@/components/ui/text";
import { useAppTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

const ANDROID_ARTWORK_BLUR =
    Platform.OS === "android" && Platform.Version >= 31;
const CAN_BLUR_ARTWORK = Platform.OS === "ios" || ANDROID_ARTWORK_BLUR;

/** Blur only the artwork under the badge. Android needs a sibling target. */
export function PlaybackRecencyArtwork({
    label,
    isFavorite = false,
    corners,
    children,
    ...artworkProps
}: ViewProps & {
    label?: string;
    isFavorite?: boolean;
    corners: "sm" | "lg" | "xl";
}) {
    const target = useRef<View>(null);
    const { scheme, colors } = useAppTheme();
    const showBadge = Boolean(label) || isFavorite;

    return (
        <View {...artworkProps}>
            {showBadge && ANDROID_ARTWORK_BLUR ? (
                <BlurTargetView ref={target} style={StyleSheet.absoluteFill}>
                    {children}
                </BlurTargetView>
            ) : (
                children
            )}
            {showBadge ? (
                <View
                    pointerEvents="none"
                    className={cn(
                        "absolute bottom-0 right-0 max-w-full overflow-hidden",
                        corners === "sm"
                            ? "rounded-tl rounded-br"
                            : corners === "lg"
                              ? "rounded-tl-lg rounded-br-lg"
                              : "rounded-tl-xl rounded-br-xl",
                    )}
                >
                    {CAN_BLUR_ARTWORK ? (
                        <BlurView
                            style={StyleSheet.absoluteFill}
                            tint={scheme}
                            intensity={55}
                            blurTarget={
                                ANDROID_ARTWORK_BLUR ? target : undefined
                            }
                            blurMethod={
                                ANDROID_ARTWORK_BLUR
                                    ? "dimezisBlurViewSdk31Plus"
                                    : undefined
                            }
                        />
                    ) : null}
                    {/* UIKit needs the native blur and its ancestors at full opacity. */}
                    <View
                        className={cn(
                            "absolute inset-0 opacity-70",
                            CAN_BLUR_ARTWORK
                                ? "bg-white/45 dark:bg-black/40"
                                : "bg-white/65 dark:bg-black/55",
                        )}
                    />
                    <View
                        className={cn(
                            "flex-row items-center gap-1 py-[3px]",
                            label ? "px-2" : "px-1",
                        )}
                    >
                        {label ? (
                            <Text
                                numberOfLines={1}
                                className="shrink text-xs font-semibold text-neutral-700 dark:text-neutral-300"
                            >
                                {label}
                            </Text>
                        ) : null}
                        {isFavorite ? (
                            <Ionicons
                                name="star"
                                size={11}
                                color={colors.brand}
                            />
                        ) : null}
                    </View>
                </View>
            ) : null}
        </View>
    );
}
