# advanced-query-builder

Obsidian-style filter builder for attribute tags. Instead of dragging tags into a boolean tree,
the user builds nested groups of `where <tag> <operator> <value>` lines, so a query can look at
a tag's value ("created_at on or after 1950-01-01"), at tag names, values, and types across
every tag on a song, or at the song's own Apple Music metadata ("Artist starts with P"). Rendered inside `features/cadenza/CadenzaScreen.tsx`, which owns the tree,
submitted query, shared results action, and the Simple / Advanced mode toggle.

## Files

| file                                | role                                                                                                                                                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types.ts`                          | The builder tree (`AdvancedGroupNode`, `AdvancedFilterNode`), `FilterField`, and `FieldKind`. Re-exports `FilterOp`; the wire format itself lives in `@/lib/query-json`.                                            |
| `AdvancedQueryUtils.ts`             | Pure: operator tables and labels, immutable tree ops, date helpers, and `buildAdvancedQuery`, which compiles the tree to `QueryJSON`. Unit tested in `AdvancedQueryUtils.test.ts`.                                  |
| `AdvancedQueryBuilder.tsx`          | Scrollable root group. Binds tree ops to `BuilderActions`; undo/redo and the results button sit on the bottom row, and the assistant button is raised over the results button (`useRaiseAssistantButton`).          |
| `FilterGroup.tsx`                   | One group: the all / any / none selector, its children, and the "Add filter" / "Add filter group" buttons. Recursive. Exports `BuilderTags` and `BuilderActions`.                                                   |
| `FilterRow.tsx`                     | One filter line: connector word, field picker (Properties, Metadata, Your tags), operator picker, value input, and the remove button. Exports `RemoveButton`.                                                       |
| `FilterValueInput.tsx`              | The value input for a line: text, number, a calendar day, a date and time, or a tag type. Its compact width is shared with Simple's value-tag popup.                                                                |
| `@/components/custom/option-picker` | Not in this folder: the liquid-glass popup list every picker here uses, shared with a song list's Sort by / Group by. Its own `Modal`, sized for a phone: near full width, up to 80% of the screen tall, 56pt rows. |
| `field-icons.ts`                    | `TYPE_ICONS` (an alias of `@/lib/tag-values::TAG_TYPE_ICONS`, shared with `TagPill`), the three "property" fields (tag name, tag value, tag type), and the metadata fields, each with its tag type's icon.          |

## The model

```ts
type AdvancedGroupNode = {
    kind: "group";
    id;
    conjunction: "and" | "or" | "none";
    children: AdvancedNode[];
};
type AdvancedFilterNode = {
    kind: "filter";
    id;
    field: FilterField | null;
    op: FilterOp | null;
    value: string;
};
type FilterField =
    | { kind: "tag"; tagId }
    | { kind: "tag_name" }
    | { kind: "tag_value" }
    | { kind: "tag_type" }
    | { kind: "metadata"; key: MetadataKey };
```

The picker's Metadata section holds the song's metadata fields, then the activity tags. A
`metadata` field is one of those: title, artist, album, genre, release date,
duration in milliseconds, explicit, or total plays. `METADATA_FIELD_KINDS` maps each key to a
field kind (`metadata_text`, `metadata_date`, `metadata_number`, `metadata_count`,
`metadata_explicit`), which picks its
operators and value input the same way a tag type does, minus "is applied" / "is not applied":
every song has metadata or none, so there is nothing to apply. Explicit offers only "is true" and
"is false". These filters only see songs whose metadata the backend has stored; see the
metadata filter notes in `backend-api/src/routes/README.md`.

The root is always a group and cannot be removed. New groups start with one empty filter. A
filter's operator list comes from its `FieldKind`: the tag's type for a `tag` field, otherwise
the field itself (`OPERATORS_BY_FIELD`). `valueKindFor(kind, op)` picks the input, and is
`"none"` for `is_empty`, `is_true`, `is_applied` and the like. `withField` / `withOp` keep the
operator and value when they still fit and reset them otherwise. Every tag type's list ends with
"is applied" / "is not applied" (`APPLIED_OPS`), which ignore the value; the tag name, tag value
and tag type fields do not offer them.

Date tags and datetime tags offer the same operators. A date filter holds a local `YYYY-MM-DD`
day and picks no time. A datetime filter holds an ISO timestamp with its seconds dropped
(`toDateTimeValue`), since the backend compares datetimes to the minute. The line reads "where" first,
then "and" in an all group and "or" in an any or none group.

## Submitting

`buildAdvancedQuery(root, tagTypes)` returns `{ ok: true, query }` or
`{ ok: false, error }`. It drops groups with no filters in them, and errors on an unfinished
filter, a deleted tag, a non-numeric number, or a query with no filters at all. Groups become
`{and: [...]}`, `{or: [...]}`, and none becomes `{not: {or: [...]}}`. Each line becomes
`{filter: {field, tag_id?, key?, op, value?}}`, and the whole thing is sent as `{where: ...}`. That is
the same `QueryJSON` the simple builder produces; this builder just uses the whole of it rather
than only the applied filters.

The Cadenza screen compiles the tree as it changes and sends every successfully built query through
`useQueryResults(query, considerDefaultTags)` from `@/lib/routes/queries`, in the body of
`POST /queries/results`. Song ids come back most relevant first; the editor uses their count directly. The advanced builder has no separate submit button. It uses the same `ResultsSummary` count button as the simple builder. The button opens the shared
`/query-results` full-screen `QueryResults` route, where MusicKit tracks and artwork are resolved.

The first switch from Simple seeds Advanced with its current query, including value-tag and
metadata predicates, only if no Advanced draft exists. The editors then keep separate drafts,
including empty drafts, and separate 20-edit undo histories. Switching never converts Advanced
back into Simple or prompts about drafts. Consecutive value typing coalesces into one undo step.
While Show suggested tags is on, the field picker has a Suggested tags section: the ones the drafts
already use, then up to 25 more searched on the server (`useDefaultTags`) as the picker's search
changes, looked up only while the picker is open. Picking one puts it in the tree and adds it to the
drafts' `suggestedTags` in one undo step (`setRootWithSuggestedTag`), so the row can draw it, the
query builds, and the setting stays locked on. A suggested tag shows the sparkles icon, as its pill
does in Simple, in the picker and on its row, and its row's accessibility label says "suggested
tag".
Header settings apply to both editors and cannot disable suggestions while either draft uses one.

## Connects to

- `@/lib/types::Tag`, `@/lib/tag-values` for type labels, and `@/lib/routes/tags::useUserTags`
  by way of the screen.
- `@/components/ui/*`, `@react-native-community/datetimepicker`.
- `@/features/query-builder/ResultsSummary` and `QueryResults` for shared result presentation.
- `@/lib/query-json` for the wire format shared with the simple builder.
- Backend: `POST /queries/results`, schema in `backend-api/src/routes/json/query.rs`, compiled to
  SQL in `backend-api/src/db/queries.rs`.

## Gotchas

- Semantics live on the backend. A song without the tag counts as empty, so `is not`, `not on`,
  `ne`, `is empty`, and `is null` match it. Text matching ignores case. The one exception is My
  Plays, where a song never played counts as 0, so "My Plays < 2" includes it.
- Activity tags (`BuilderTags.activity`) are filtered like any other tag of their type. They come
  from `useActivityTags` by way of the screen, and the screen adds their types to the map
  `buildAdvancedQuery` checks, or a filter on one would read as a deleted tag.
- The checkbox activity tags (In My Library, Favorited, Tagged) are never empty: a song without
  one is false, so `is false` and `is not applied` match it and `is null` matches nothing.
- The query is evaluated over every song Cadenza knows, not just tagged songs or the library, so
  a song with no Cadenza tags at all can match `is not applied` and the other negative operators.
  Of the songs that are not the user's own, only the first 1000 come back.
- An incomplete filter compiles to no request and shows its build error beneath the editor. Once
  the tree is valid, its result count refreshes automatically.
- Node ids come from a module-level counter, not `nanoid`, so the pure utils stay import-free.

---

Touching files in this directory? Update this README in the same change.
See [../../../../AGENT_GUIDE.md](../../../../AGENT_GUIDE.md).

Duration fields use numeric operators and the shared hours/minutes/seconds wheel. Values compile to integer millisecond strings.

Compact duration value inputs shorten and mute their placeholder to fit the constraint popup.
