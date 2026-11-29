import { cn } from "@/lib/utils";
import { createContext, useContext } from "react";
import { View } from "react-native";

export const SkeletonAnimationContext = createContext(true);

function Skeleton({
    className,
    still = false,
    ...props
}: React.ComponentProps<typeof View> & {
    /**
     * A plain box with no animation at all. Starting many pulses at once is
     * costly, so a screen's very first frame uses still ones.
     */
    still?: boolean;
}) {
    const animated = useContext(SkeletonAnimationContext);
    return (
        <View
            className={cn(
                "bg-accent rounded-md",
                // Establish the animated host on mount, including while paused.
                !still && (animated ? "animate-pulse" : "animate-none"),
                className,
            )}
            {...props}
        />
    );
}

export { Skeleton };
