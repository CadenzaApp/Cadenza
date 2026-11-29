import Ionicons from "@expo/vector-icons/Ionicons";
import { Pressable, View } from "react-native";

import { cn } from "@/lib/utils";

const ANSWER_SIZE = 36;

/**
 * A red circle with an X and a green circle with a check, for turning
 * something down or letting it through: a friend request, a join request, or
 * a suggestion. `disabled` dims both while an answer is in flight.
 */
export function AnswerButtons({
    rejectLabel,
    acceptLabel,
    onReject,
    onAccept,
    disabled = false,
}: {
    rejectLabel: string;
    acceptLabel: string;
    onReject: () => void;
    onAccept: () => void;
    disabled?: boolean;
}) {
    const buttons = [
        {
            label: rejectLabel,
            onPress: onReject,
            icon: "close",
            bg: "bg-destructive",
        },
        {
            label: acceptLabel,
            onPress: onAccept,
            icon: "checkmark",
            bg: "bg-success",
        },
    ] as const;
    return (
        <View className={cn("flex-row gap-3", disabled && "opacity-50")}>
            {buttons.map(({ label, onPress, icon, bg }) => (
                <Pressable
                    key={icon}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    accessibilityState={{ disabled }}
                    disabled={disabled}
                    hitSlop={6}
                    onPress={onPress}
                    className={cn(
                        "items-center justify-center rounded-full active:opacity-70",
                        bg,
                    )}
                    style={{ width: ANSWER_SIZE, height: ANSWER_SIZE }}
                >
                    <Ionicons name={icon} size={20} color="#ffffff" />
                </Pressable>
            ))}
        </View>
    );
}
