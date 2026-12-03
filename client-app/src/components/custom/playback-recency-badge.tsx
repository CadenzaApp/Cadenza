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
    corners,
    children,
    ...artworkProps
}: ViewProps & {
    label?: string;
    corners: "lg" | "xl";
}) {
    const target = useRef<View>(null);
    const { scheme } = useAppTheme();

    return (
        <View {...artworkProps}>
            {label && ANDROID_ARTWORK_BLUR ? (
                <BlurTargetView ref={target} style={StyleSheet.absoluteFill}>
                    {children}
                </BlurTargetView>
            ) : (
                children
            )}
            {label ? (
                <View
                    pointerEvents="none"
                    className={cn(
                        "absolute bottom-0 right-0 max-w-full overflow-hidden",
                        corners === "lg"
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
                    <View
                        className={cn(
                            "px-2 py-[3px]",
                            CAN_BLUR_ARTWORK
                                ? "bg-white/45 dark:bg-black/40"
                                : "bg-white/65 dark:bg-black/55",
                        )}
                    >
                        <Text
                            numberOfLines={1}
                            className="text-xs font-semibold text-neutral-700 dark:text-neutral-300"
                        >
                            {label}
                        </Text>
                    </View>
                </View>
            ) : null}
        </View>
    );
}
