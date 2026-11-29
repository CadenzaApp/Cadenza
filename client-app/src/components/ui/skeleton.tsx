import { cn } from "@/lib/utils";
import { View } from "react-native";

/**
 * A plain gray box standing in for content that is still loading. It does
 * not pulse: starting many pulses at once held back the frame they were in.
 */
function Skeleton({ className, ...props }: React.ComponentProps<typeof View>) {
    return (
        <View className={cn("bg-accent rounded-md", className)} {...props} />
    );
}

export { Skeleton };
