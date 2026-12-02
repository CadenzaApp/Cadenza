import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
    AccessibilityInfo,
    Pressable,
    ScrollView,
    useWindowDimensions,
    View,
    type NativeScrollEvent,
    type NativeSyntheticEvent,
} from "react-native";

import { cn } from "@/lib/utils";

import { nextPage, pageAtOffset } from "./paged-carousel-pages";

/** How long a page shows before the next one slides in. */
const DEFAULT_INTERVAL_MS = 6000;

/**
 * Whole pages, screen wide, side by side. The user swipes a page at a time,
 * and the row also turns to the next page on its own every `intervalMs`, back
 * to the first after the last. Dots under it show where you are and jump to a
 * page.
 *
 * Turning on its own stops while the screen is not focused, while a finger is
 * on the row, while `paused` is set (a popup is open over it), and for good
 * when Reduce Motion or a screen reader is on. A swipe starts the wait over.
 *
 * Pages may differ in height; the row is as tall as the tallest, so it does
 * not jump as it turns. Place it full width, not inside a `px-5` column.
 */
export function PagedCarousel<T>({
    pages,
    keyOf,
    renderPage,
    label,
    intervalMs = DEFAULT_INTERVAL_MS,
    firstDelayMs = 0,
    paused = false,
}: {
    pages: readonly (readonly T[])[];
    keyOf: (page: readonly T[], index: number) => string;
    renderPage: (page: readonly T[], index: number) => ReactNode;
    /** What the row holds, for the page dots' labels. */
    label: string;
    intervalMs?: number;
    /**
     * Added to the first wait only, so shelves on one screen do not all turn
     * at the same moment.
     */
    firstDelayMs?: number;
    paused?: boolean;
}) {
    const { width } = useWindowDimensions();
    const scrollRef = useRef<ScrollView>(null);
    const [page, setPage] = useState(0);
    const [dragging, setDragging] = useState(false);
    const [turned, setTurned] = useState(false);
    const isFocused = useIsFocused();
    const autoAllowed = useAutoAdvanceAllowed();
    const count = pages.length;
    const current = Math.min(page, Math.max(count - 1, 0));
    const running =
        isFocused && autoAllowed && !paused && !dragging && count > 1;

    useEffect(() => {
        if (!running) return;
        const wait = intervalMs + (turned ? 0 : firstDelayMs);
        const timer = setTimeout(() => {
            const next = nextPage(current, count);
            scrollRef.current?.scrollTo({
                x: next * width,
                y: 0,
                animated: true,
            });
            setTurned(true);
            setPage(next);
        }, wait);
        return () => clearTimeout(timer);
    }, [running, current, count, width, intervalMs, firstDelayMs, turned]);

    function settle(event: NativeSyntheticEvent<NativeScrollEvent>) {
        setDragging(false);
        setPage(pageAtOffset(event.nativeEvent.contentOffset.x, width, count));
    }

    function jumpTo(index: number) {
        scrollRef.current?.scrollTo({ x: index * width, y: 0, animated: true });
        setPage(index);
    }

    if (count === 0) return null;

    return (
        <View>
            <ScrollView
                ref={scrollRef}
                horizontal
                pagingEnabled
                directionalLockEnabled
                nestedScrollEnabled
                showsHorizontalScrollIndicator={false}
                onScrollBeginDrag={() => setDragging(true)}
                onScrollEndDrag={settle}
                onMomentumScrollEnd={settle}
            >
                {pages.map((items, index) => (
                    <View key={keyOf(items, index)} style={{ width }}>
                        {renderPage(items, index)}
                    </View>
                ))}
            </ScrollView>

            {count > 1 ? (
                <View className="flex-row justify-center gap-2 pt-3">
                    {pages.map((items, index) => (
                        <Pressable
                            key={keyOf(items, index)}
                            accessibilityRole="button"
                            accessibilityLabel={`${label}, page ${index + 1} of ${count}`}
                            accessibilityState={{ selected: index === current }}
                            onPress={() => jumpTo(index)}
                            hitSlop={6}
                        >
                            <View
                                className={cn(
                                    "h-1.5 w-1.5 rounded-full",
                                    index === current
                                        ? "bg-foreground"
                                        : "bg-muted-foreground opacity-40",
                                )}
                            />
                        </Pressable>
                    ))}
                </View>
            ) : null}
        </View>
    );
}

/**
 * False while Reduce Motion or a screen reader is on. Content that moves on
 * its own is hard to follow with either, and a screen reader's focus would be
 * pulled off the item it is reading.
 */
function useAutoAdvanceAllowed() {
    const [reduceMotion, setReduceMotion] = useState(false);
    const [screenReader, setScreenReader] = useState(false);

    useEffect(() => {
        let live = true;
        async function read() {
            try {
                const [motion, reader] = await Promise.all([
                    AccessibilityInfo.isReduceMotionEnabled(),
                    AccessibilityInfo.isScreenReaderEnabled(),
                ]);
                if (!live) return;
                setReduceMotion(motion);
                setScreenReader(reader);
            } catch {
                // unknown reads as off; the listeners still catch a change
            }
        }
        void read();
        const motion = AccessibilityInfo.addEventListener(
            "reduceMotionChanged",
            setReduceMotion,
        );
        const reader = AccessibilityInfo.addEventListener(
            "screenReaderChanged",
            setScreenReader,
        );
        return () => {
            live = false;
            motion.remove();
            reader.remove();
        };
    }, []);

    return !reduceMotion && !screenReader;
}
