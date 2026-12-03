import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useTheme } from "expo-router/react-navigation";

import { Text } from "@/components/ui/text";
import { useDefaultTags } from "@/lib/routes/tags";
import type { Tag } from "@/lib/types";
import { cn } from "@/lib/utils";

import {
    OPERATORS_BY_FIELD,
    OPERATOR_LABELS,
    fieldKindOf,
    valueKindFor,
} from "./AdvancedQueryUtils";
import type { BuilderActions, BuilderTags } from "./FilterGroup";
import { FilterValueInput } from "./FilterValueInput";
import { OptionPicker, PickerSection } from "@/components/custom/option-picker";
import { METADATA_FIELDS, PROPERTY_FIELDS, TYPE_ICONS } from "./field-icons";
import {
    AdvancedFilterNode,
    FilterField,
    FilterOp,
    MetadataKey,
} from "./types";

/**
 * Just wide enough for "where", so every line's filter starts at the same
 * spot without leaving a gap after the word.
 */
const CONNECTOR_WIDTH = 42;
/** How many suggested tags the field picker lists for its search. */
const SUGGESTED_TAG_LIMIT = 25;
/** What marks a suggested tag, the same as its pill in the simple builder. */
const SUGGESTED_ICON = "sparkles";

type Props = {
    filter: AdvancedFilterNode;
    /** "where", "and", or "or" */
    connector: string;
    tags: BuilderTags;
    actions: BuilderActions;
};

function fieldKey(field: FilterField | null): string | null {
    if (!field) return null;
    if (field.kind === "tag") return `tag:${field.tagId}`;
    if (field.kind === "metadata") return `metadata:${field.key}`;
    return field.kind;
}

function fieldFromKey(key: string): FilterField {
    if (key.startsWith("tag:")) {
        return { kind: "tag", tagId: Number(key.slice("tag:".length)) };
    }
    if (key.startsWith("metadata:")) {
        return {
            kind: "metadata",
            key: key.slice("metadata:".length) as MetadataKey,
        };
    }
    return { kind: key as "tag_name" | "tag_value" | "tag_type" };
}

/**
 * One "where <tag> <operator> <value>" line. The line scrolls sideways when it
 * is wider than the screen; the remove button stays pinned on the right.
 */
export function FilterRow({ filter, connector, tags, actions }: Props) {
    const { colors } = useTheme();
    const [picker, setPicker] = useState<"field" | "op" | null>(null);
    const [suggestedSearch, setSuggestedSearch] = useState("");
    // suggested tags are only looked up while the field picker is open
    const lookingUp = tags.includeSuggested && picker === "field";
    const { defaultTags } = useDefaultTags(
        suggestedSearch.trim(),
        lookingUp,
        SUGGESTED_TAG_LIMIT,
    );
    // the ones the drafts already use, then the search's, each once and
    // never one of the user's own or an activity tag
    const suggestedOptions = useMemo(() => {
        if (!tags.includeSuggested) return [];
        const taken = new Set(
            [...tags.list, ...tags.activity].map((tag) => tag.id),
        );
        const found = new Map<number, Tag>();
        for (const tag of [
            ...tags.suggested,
            ...(lookingUp ? (defaultTags ?? []) : []),
        ]) {
            if (!taken.has(tag.id) && !found.has(tag.id)) {
                found.set(tag.id, tag);
            }
        }
        return [...found.values()];
    }, [
        defaultTags,
        lookingUp,
        tags.activity,
        tags.includeSuggested,
        tags.list,
        tags.suggested,
    ]);

    const kind = fieldKindOf(filter.field, tags.types);
    const ops = kind ? OPERATORS_BY_FIELD[kind] : [];
    const valueKind =
        kind && filter.op ? valueKindFor(kind, filter.op) : "none";

    let fieldLabel = "Select tag";
    let fieldIcon = TYPE_ICONS.basic;
    let fieldIconColor = colors.text;
    let suggestedField = false;
    if (filter.field?.kind === "tag") {
        const tag = tags.byId.get(filter.field.tagId);
        fieldLabel = tag?.name ?? "Unknown tag";
        suggestedField = tags.suggestedIds.has(filter.field.tagId);
        if (tag) {
            fieldIcon = suggestedField ? SUGGESTED_ICON : TYPE_ICONS[tag.type];
            fieldIconColor = tag.color;
        }
    } else if (filter.field?.kind === "metadata") {
        const metadataKey = filter.field.key;
        const metadata = METADATA_FIELDS.find((m) => m.key === metadataKey);
        if (metadata) {
            fieldLabel = metadata.label;
            fieldIcon = metadata.icon;
            fieldIconColor = metadata.iconColor;
        }
    } else if (filter.field) {
        const kindOfField = filter.field.kind;
        const property = PROPERTY_FIELDS.find((p) => p.kind === kindOfField);
        if (property) {
            fieldLabel = property.label;
            fieldIcon = property.icon;
        }
    }

    const fieldSections: PickerSection[] = useMemo(
        () => [
            {
                title: "Properties",
                options: PROPERTY_FIELDS.map((property) => ({
                    key: property.kind,
                    label: property.label,
                    icon: property.icon,
                })),
            },
            // everything the user never tags by hand: the song's Apple Music
            // metadata, then the activity tags set by listening. the same order
            // as the Metadata Tags section on the Tags page
            {
                title: "Metadata",
                options: [
                    ...METADATA_FIELDS.map((metadata) => ({
                        key: `metadata:${metadata.key}`,
                        label: metadata.label,
                        icon: metadata.icon,
                        iconColor: metadata.iconColor,
                    })),
                    ...tags.activity.map((tag) => ({
                        key: `tag:${tag.id}`,
                        label: tag.name,
                        icon: TYPE_ICONS[tag.type],
                        iconColor: tag.color,
                    })),
                ],
            },
            {
                title: "Your tags",
                options: tags.list.map((tag) => ({
                    key: `tag:${tag.id}`,
                    label: tag.name,
                    icon: TYPE_ICONS[tag.type],
                    iconColor: tag.color,
                })),
            },
            // empty, and so left out, while Include suggested tags is off
            {
                title: "Suggested tags",
                options: suggestedOptions.map((tag) => ({
                    key: `tag:${tag.id}`,
                    label: tag.name,
                    icon: SUGGESTED_ICON,
                    iconColor: tag.color,
                })),
            },
        ],
        [tags.list, tags.activity, suggestedOptions],
    );

    function closePicker() {
        setPicker(null);
        setSuggestedSearch("");
    }

    function pickField(key: string) {
        closePicker();
        const field = fieldFromKey(key);
        const suggested =
            field.kind === "tag"
                ? suggestedOptions.find((tag) => tag.id === field.tagId)
                : undefined;
        if (suggested) actions.pickSuggestedTag(filter.id, suggested);
        else actions.setFilterField(filter.id, field);
    }

    return (
        <View className="flex-row items-center gap-1.5">
            <Text
                numberOfLines={1}
                className="text-sm text-muted-foreground"
                style={{ width: CONNECTOR_WIDTH }}
            >
                {connector}
            </Text>

            <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                className="flex-1"
            >
                <View className="flex-row items-center rounded-md border border-border bg-background">
                    <Pressable
                        onPress={() => setPicker("field")}
                        accessibilityLabel={
                            filter.field
                                ? `Filter on ${fieldLabel}${suggestedField ? ", suggested tag" : ""}`
                                : "Choose what to filter on"
                        }
                        accessibilityHint="Choose what to filter on"
                        className="h-10 flex-row items-center gap-1.5 px-3 active:bg-accent"
                    >
                        <Ionicons
                            name={fieldIcon}
                            size={16}
                            color={fieldIconColor}
                        />
                        <Text
                            className={cn(
                                "text-sm",
                                !filter.field && "text-muted-foreground",
                            )}
                            numberOfLines={1}
                        >
                            {fieldLabel}
                        </Text>
                        <Ionicons
                            name="chevron-expand"
                            size={14}
                            color={colors.text}
                        />
                    </Pressable>

                    {kind && filter.op && (
                        <>
                            <View className="h-10 w-px bg-border" />
                            <Pressable
                                onPress={() => setPicker("op")}
                                accessibilityLabel="Choose an operator"
                                className="h-10 flex-row items-center gap-1.5 px-3 active:bg-accent"
                            >
                                <Text className="text-sm">
                                    {OPERATOR_LABELS[filter.op]}
                                </Text>
                                <Ionicons
                                    name="chevron-expand"
                                    size={14}
                                    color={colors.text}
                                />
                            </Pressable>
                        </>
                    )}

                    {valueKind !== "none" && (
                        <>
                            <View className="h-10 w-px bg-border" />
                            <FilterValueInput
                                kind={valueKind}
                                value={filter.value}
                                onChange={(value) =>
                                    actions.updateFilter(filter.id, (f) => ({
                                        ...f,
                                        value,
                                    }))
                                }
                            />
                        </>
                    )}
                </View>
            </ScrollView>

            <RemoveButton
                label="Remove filter"
                onPress={() => actions.remove(filter.id)}
            />

            <OptionPicker
                visible={picker === "field"}
                title="Filter on"
                searchable
                onSearchChange={setSuggestedSearch}
                sections={fieldSections}
                selectedKey={fieldKey(filter.field)}
                emptyText="No matching fields"
                onSelect={pickField}
                onClose={closePicker}
            />

            <OptionPicker
                visible={picker === "op"}
                title="Operator"
                sections={[
                    {
                        options: ops.map((op) => ({
                            key: op,
                            label: OPERATOR_LABELS[op],
                        })),
                    },
                ]}
                selectedKey={filter.op}
                onSelect={(key) => {
                    setPicker(null);
                    actions.setFilterOp(filter.id, key as FilterOp);
                }}
                onClose={() => setPicker(null)}
            />
        </View>
    );
}

export function RemoveButton({
    label,
    onPress,
}: {
    label: string;
    onPress: () => void;
}) {
    const { colors } = useTheme();
    return (
        <Pressable
            onPress={onPress}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={label}
            className="h-8 w-8 items-center justify-center rounded-md active:bg-accent"
        >
            <Ionicons name="close" size={18} color={colors.text} />
        </Pressable>
    );
}
