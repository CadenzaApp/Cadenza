# query-builder

Simple Boolean queries over basic tags, value tags, and song metadata. Cadenza owns drafts,
history, settings, and results navigation; see [../cadenza/README.md](../cadenza/README.md).

## Entry points

| File                                                         | Responsibility                                                                                                                                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QueryBuilder.tsx`                                           | Drop edits, tap placement, constraint editing, and palette position.                                                                                                                                                |
| `ConditionList.tsx`                                          | Cards, insertion gaps, connectors, and editor-action context.                                                                                                                                                       |
| `MeasuredReorderList.tsx`, `reorder-utils.ts`                | Variable-height reorder gestures, springs, and release lifecycle.                                                                                                                                                   |
| `DragContext.tsx`, `drag-utils.ts`                           | Drag sessions, measurements, hit testing, and targeted hover subscriptions.                                                                                                                                         |
| `DropViewport.tsx`, `DropSlot.tsx`                           | Shared scroll/clipping geometry and registered drop targets.                                                                                                                                                        |
| `DraggablePill.tsx`, `DragGhost.tsx`                         | Tag gestures and pickup presentation.                                                                                                                                                                               |
| `GroupModeControl.tsx`                                       | Compact sliders and optional interactive Venn diagrams.                                                                                                                                                             |
| `TagPalette.tsx`, `palette-geometry.ts`                      | Sliding palette, search, sections, and height limits.                                                                                                                                                               |
| `TagConstraintDialog.tsx`, `QueryTagPill.tsx`                | Typed predicates and their pill labels.                                                                                                                                                                             |
| `QueryUtils.ts`, `QueryConversion.ts`, `metadata-palette.ts` | Immutable edits, wire compilation, one-way Advanced seeding, and metadata identities.                                                                                                                               |
| `QueryImport.ts`                                             | The way back: a wire query into Simple's conditions (`queryToSimple`, when `fitsSimple`) or Advanced's tree (`queryToAdvanced`, which holds any query), for a query made outside the builder, like the assistant's. |
| `ResultsSummary.tsx`, `QueryResults.tsx`                     | Result count/action and the full playable collection.                                                                                                                                                               |

## Query semantics

Simple has one outer ALL/ANY rule. Every edit normalizes boundary connectors, so reordering
cannot change Boolean meaning. The compiler also preserves left-to-right legacy mixed
connectors; seeding Advanced expresses those explicitly as nested groups.

A condition is a single tag, optionally negated, or a flat group. ALL means AND, ANY means OR,
and NONE means NOT OR. A positive single promoted to a group starts at ALL; a negative single
starts at NONE. Removing a group's penultimate tag collapses it to a single, negated for NONE.
A stable layout identity survives promotion and collapse. Groups reject repeated basic tag IDs. Advanced tags may repeat with distinct constraints, such as a numeric range.
Value tags share Advanced's operators, typed inputs, and validation. Metadata pills use negative
IDs only for presentation and compile to metadata fields rather than stored tag IDs.

## Construction and palette

Drag tags onto cards to join groups or onto insertion gaps/blank workspace to create groups.
Tap a palette tag to add it immediately when empty; otherwise choose a dashed placement outline.
Tap elsewhere to cancel. Tap a basic query tag to remove it; value tags open an edit/delete popup.
New value tags enter the query only after Apply. Text predicates render quoted values.
The keyboard-aware glass popup keeps value operators beside the input and valueless operators below.

The palette has one neutral filled search field styled like the condition operator controls that fills the heading row to the side padding. Its sections cover basic, suggested, advanced, metadata, and activity tags. Show activity tags in query settings adds listening and library fields such as First Played, Last Played, and My Plays.
Optional sections have compact headings and rules. Owned tags show applied-song counts;
query pills omit counts. Your tags and Search scroll with the tags; the resize handle stays fixed.
Memoized sections/cells and symmetric padded pill touch areas keep interaction costs bounded.

The sheet stays 450 points tall and moves with a UI-thread translation. Its initial visible height
is 268 points plus any compatibility-player inset. The minimum includes the platform tab/player
inset and 64 points for the handle/heading. Floating actions follow its top edge; query scroll
clearance updates on release. A bottom spacer tracks the obscured portion of the palette so the final tag row can clear the bottom controls without allowing the whole list to scroll away.
Palette scrolling stays enabled at every height, including the minimum. Palette tag pickup
requires a 155ms hold, so ordinary vertical swipes scroll rather than start a tag drag.
Query tags also activate after a 155ms hold, with a pickup haptic before movement. Short taps
still remove basic tags or edit value tags. The
whole visible palette accepts delete drops without the query-content bottom inset. Its delete
prompt centers above the playback/navigation clearance and keeps the glass backdrop visible.

## Gesture and rendering contracts

- Gesture Handler 3 hooks preserve handler identity during pickup. Reorder handles use virtual
  detectors under a list-level intercepting detector so row movement does not detach a handler.
  Canceled deactivation rolls back instead of committing a drop.
  Handles reorder cards; other card controls and surfaces retain their own interactions.
- Commands, presentation, and keyed hover subscriptions are separate. Only the old and new
  hover targets are notified. Coordinates and palette motion stay on the UI runtime.
- Drop sessions await pickup measurements and remeasure on release. Version checks reject
  canceled/stale sessions; native measurement times out if a view disappears. Cached rectangles
  follow scroll/sheet offsets and clip against the heading, palette, and navigation/player.
- Settled reorder rows use natural layout. Transforms spring neighbors aside during drag.
  Release keeps the source elevated until its spring, commit, React order, and native layout
  all agree. Canceled, rejected, and failed drops roll back and complete cleanup.
- Do not apply native entering/exiting opacity animations to glass ancestors. Group entry uses
  a separate translation wrapper; scroll clipping is disabled to keep native glass attached.
  On iOS 26, animating an ancestor through zero opacity can leave its material transparent.
- Keep shared-constant defaults inside worklet bodies; serialized default arguments cannot
  access captured constants before the closure is unpacked.
- Avoid dynamically switching NativeWind shadow/alpha utilities on these controls; use inline
  dynamic styles to avoid the existing native navigation-context failure.

## Full results

A query runs over every song Cadenza knows, not just the library (see the query compiler in
`backend-api/src/db/README.md`), so "not pop" can match thousands of songs. `/query-results`:

- Reads `useArrangedTrackList` over the query, fetched once and held while the screen is open.
  Tagging or playing a song invalidates `/queries/results`, and a list that refetched under the
  user would skip or repeat rows. Changing the sort or group fetches a new result.
- Sorted or grouped, draws every row from the backend's stored rows, which come with the result,
  so nothing waits on Apple. Unsorted, resolves ids with `usePagedTracksForSongIds`, 50 at a time
  as the list scrolls. Either way rows only append: an id still being looked up ends the list
  until it resolves, an id Apple Music cannot see is left out, and two ids for one track show it
  once. Never ask Apple for a whole result at once.
- Sorts and groups on the backend, by any tag (metadata and activity tags included), so the
  whole result is ordered rather than the loaded rows. Sort by None, the default, is the
  user's own songs first, all of them, then the rest. Any sort or group is the first 1,000 songs
  in that order, the user's own or not. The choice is never saved: the screen opens with both at
  None every time.
- Counts with `matchCountLabel`, which reads `999+ songs` from 1000 matches up, and whenever the
  backend capped the songs from outside the user's own at 1000. Once every song is looked up, one
  summary line takes over with the count and total length, like `1070 songs, 68 hours 33
minutes`; a capped query keeps its `999+ songs` there rather than the number that came back.
  A footer says when the list is complete or capped.
- Unsorted, plays every song that is certainly the user's own (`certain`), loaded or not, plus
  the others already loaded, in list order (`queryQueueIds`, then `resolveTracks`). Sorted or
  grouped, plays only the songs the list has shown. A second tap while that
  resolves is ignored. Play turns shuffle off and Shuffle turns it on, like an album.

## Validation

`QueryUtils.test.ts` checks edits, wire shapes, and count labels. `QueryImport.test.ts` loads every
query in `backend-api/src/services/assistant/builder_fixtures.json`, which the backend's `fits_simple`
reads too, so both agree on which builder a query fits, and checks each comes back out unchanged. `@/lib/paged-tracks.test.ts`
checks result paging and the play queue. `QueryConversion.test.ts` checks one-way
seeding, metadata/value predicates, truth tables, and reorder invariance. `drag-utils.test.ts`
covers clipping, fast/stale drops, measurement failure, and targeted hover notifications.
`reorder-utils.test.ts` covers variable heights, repeated swaps, native layout acknowledgement,
edge scrolling, and release rollback. `scripts/palette-worklets.test.cjs` executes the transformed
palette helpers in an isolated runtime. History/draft tests live in Cadenza.
Native gesture smoothness and glass rendering require real-device verification.

Constraint popup controls use translucent gray fills and contrasting borders in both themes.

The shared query selector uses the solid neutral gray for its track and AND/OR connectors and lines with bright foreground labels in dark mode; its sliding indicator keeps the original color. The connector pill has no outline. Light mode retains its original selector background.

Matching Songs shows the full match count and summed duration beneath the header, using the
album and playlist summary format. Complete stored durations are reused first. Missing metadata resolves through the shared
MusicKit cache independently of visible pages and open groups. The duration appears only once all matches
have been resolved; failed reads never display a partial duration as the total.
