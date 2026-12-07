import { SettingHelpRow } from "@/components/ui/setting-help-row";
import { GlassIconButton } from "@/components/ui/glass-icon-button";
import { Text } from "@/components/ui/text";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useTheme } from "expo-router/react-navigation";
import { useState } from "react";
import { ModalPopup } from "@/components/custom/modal-popup";
import { GlassButton } from "@/components/ui/glass-button";
import { GlassToggle } from "@/components/ui/glass-toggle";
import type { QuerySettings } from "./query-settings";
import { Pressable, View } from "react-native";

const SETTING_ROWS: {
    key: keyof QuerySettings;
    label: string;
    help: string;
    accessibilityLabel: string;
}[] = [
    {
        key: "libraryOrTagged",
        label: "Show your songs only",
        help: "Your songs are the ones in your Apple Music library plus any song you have tagged, even if it is not in your library. Turn this on to match only those. When it is off, queries can find any song at all.",
        accessibilityLabel: "Show your songs only",
    },
    {
        key: "showVennDiagrams",
        label: "Show Venn diagrams",
        help: "Show a small diagram of how each tag group matches songs.",
        accessibilityLabel: "Show Venn diagrams",
    },
    {
        key: "showUndoRedo",
        label: "Show undo/redo",
        help: "Show the undo and redo buttons beside the results button. Up to 20 query edits are kept.",
        accessibilityLabel: "Show undo and redo",
    },
    {
        key: "includeSuggested",
        label: "Show suggested tags",
        help: "Show shared suggested tags in the palette and count them when matching songs in either editor.",
        accessibilityLabel: "Show suggested tags",
    },
    {
        key: "showAdvancedTags",
        label: "Show advanced tags",
        help: "Show tags with text, number, date, time, or checkbox values in the Simple tag palette. Existing query tags stay in place when this is off.",
        accessibilityLabel: "Show advanced tags in tag palette",
    },
    {
        key: "showMetadataTags",
        label: "Show metadata tags",
        help: "Show song fields such as title, artist, release date, and duration in the Simple tag palette. Existing query filters stay in place when this is off.",
        accessibilityLabel: "Show metadata tags in tag palette",
    },
    {
        key: "showActivityTags",
        label: "Show activity tags",
        help: "Show tags such as First Played, Last Played, and My Plays in the Simple tag palette. Existing query filters stay in place when this is off.",
        accessibilityLabel: "Show activity tags in tag palette",
    },
];

export function QuerySettingsDialog({
    visible,
    onClose,
    settings,
    onChange,
    suggestedRequired,
}: {
    visible: boolean;
    onClose: () => void;
    settings: QuerySettings;
    onChange: (key: keyof QuerySettings, value: boolean) => void;
    suggestedRequired: boolean;
}) {
    const [helpOpen, setHelpOpen] = useState<keyof QuerySettings | null>(null);
    function close() {
        setHelpOpen(null);
        onClose();
    }
    return (
        <ModalPopup
            visible={visible}
            onClose={close}
            title="Query settings"
            titleClassName="text-xl font-bold"
            contentStyle={{ width: "90%" }}
        >
            <View className="relative">
                {SETTING_ROWS.map(
                    ({ key, label, help, accessibilityLabel }) => {
                        const required =
                            key === "includeSuggested" && suggestedRequired;
                        return (
                            <SettingHelpRow
                                key={key}
                                label={label}
                                help={
                                    required
                                        ? "Suggested tags appear in the palette and count when matching songs in either editor. Remove them from both query drafts before turning this off; your queries will not be cleared."
                                        : help
                                }
                                helpPlacement={
                                    key === "includeSuggested"
                                        ? "above"
                                        : "below"
                                }
                                helpOpen={helpOpen === key}
                                onHelpPress={() =>
                                    setHelpOpen(helpOpen === key ? null : key)
                                }
                            >
                                {required ? (
                                    <Text
                                        className="text-sm"
                                        accessibilityLabel="Suggested tags required by a query draft"
                                    >
                                        On
                                    </Text>
                                ) : (
                                    <GlassToggle
                                        value={settings[key]}
                                        onValueChange={(value) =>
                                            onChange(key, value)
                                        }
                                        accessibilityLabel={accessibilityLabel}
                                    />
                                )}
                            </SettingHelpRow>
                        );
                    },
                )}
            </View>
            <GlassButton className="mt-3" onPress={close}>
                <Text className="text-sm">Done</Text>
            </GlassButton>
        </ModalPopup>
    );
}

export function HistoryActionButton({
    icon,
    label,
    disabled,
    onPress,
    grouped = false,
}: {
    icon: "arrow-undo" | "arrow-redo";
    label: string;
    disabled: boolean;
    onPress: () => void;
    grouped?: boolean;
}) {
    const { colors } = useTheme();
    const content = (
        <View style={{ opacity: disabled ? 0.35 : 1 }}>
            <Ionicons name={icon} size={18} color={colors.text} />
        </View>
    );
    if (grouped) {
        return (
            <Pressable
                onPress={onPress}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ disabled }}
                className="h-9 w-9 items-center justify-center active:opacity-65"
            >
                {content}
            </Pressable>
        );
    }
    return (
        <GlassIconButton
            size={36}
            onPress={onPress}
            accessibilityLabel={label}
            accessibilityState={{ disabled }}
            disabled={disabled}
        >
            {content}
        </GlassIconButton>
    );
}
