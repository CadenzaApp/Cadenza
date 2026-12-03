# components

Two directories with different rules.

- `ui/` - generic primitives, shadcn-style, generated or adapted. Styled with nativewind and
  built on `@rn-primitives/*`. No app concepts. A `Button` here does not know what a tag is.
- `custom/` - Cadenza components. They know about tags, songs, and playback, and they call hooks
  from `@/lib`.

New code goes in `custom/` unless it is a genuinely generic primitive. If you find yourself
importing `@/lib/routes/*` into a file under `ui/`, it belongs in `custom/`.

## Files

Social spotlights use iOS glass and Android artwork with faded edges. Tapping a
song's title, artist, or label opens its menu; holding either kind adds a haptic.
Artists offer Hide; songs also open the full player (without autoplay) or artist.
Dragging either way past 30 percent (at least 64 points) slides the card out and
closes its gap. Dismissals persist per account on this device. Failed topic reads
hide the card until refresh; failed artwork uses an icon. Dividers follow the
visible posts after filtering.

### custom/

`error-notice.tsx` exports `ErrorNotice`, the component a screen renders instead of an error's
own message. It runs the thrown value through `@/lib/app-error::classifyError` and shows a
heading, one sentence, and whatever way out exists (reconnect Apple Music, sign in again). Raw
error text never goes on screen: a native MusicKit rejection stringifies to a Swift stack trace
and a backend rejection is a bare `{ error_type }`. The cause still reaches the console.

`peek-carousel.tsx` exports `PeekCarousel`, the sideways shelf on Social and profiles: `visible`
items whole and a peek of the next, snapping one at a time. An edge with more past it fades out
through an alpha mask, so it works over any background. It bleeds past a `px-5` column.

`paged-carousel.tsx` exports `PagedCarousel`, whole screen-wide pages that swipe one at a time and
also turn on their own (6 seconds by default, back to the first after the last), with page dots
under them. Turning on its own stops while the screen is unfocused, while a finger is on it, while
`paused` is set, and when Reduce Motion or a screen reader is on.
`paged-carousel-pages.ts` holds the page math, tested.

`swipe-to-delete.tsx` exports `SwipeToDelete`, Apple's swipe left to delete: the row slides over
red with a white trash centered in what shows, a long pull deletes on release, a short one rests
open with the trash to tap. The row paints its own background. Notifications use it.

`bottom-sheet.tsx` exports `BottomSheet`, a sheet the app draws: full width, flush with the
bottom, a set fraction of the screen tall, closed by the X, the backdrop, or a drag down on its
top bar. Use it where a native sheet shorter than the screen would get iOS's inset card.

### ui/

`setting-help-row.tsx` shares the query builder's label, toggle slot, and information popover
with Songs settings. A one-row modal reserves the measured popover height while it is open,
so help is not clipped by the card.

`sliding-tab-pager.tsx` exports `SlidingTabPager`: a fixed row of text tabs with an accent
underline and continuously swipeable, always-mounted pages. Library Playlists and Queries
use it. Its page context assigns scroll and rail ownership to the active panel and prevents
repeating the top-rail inset inside each list.

`badge`, `button`, `card`, `dialog`, `glass-surface`, `glass-button`, `glass-confirm-dialog`,
`glass-icon-button`, `glass-input`, `glass-panel`, `glass-pill`, `glass-toggle`, `segmented-control`, `input`,
`label`, `separator`, `skeleton`, `tabs`, `text`, `native-only-animated-view`, `detail-screen`,
`nebula-backdrop`, `crossfade`, `floating-back-button`, `dialog-close-button`,
`pressed-fill`, `remote-artwork`, `glass-icon-group`.

`glass-icon-group.tsx` exports `GlassIconGroup`, icon buttons sharing one glass capsule, like Apple
Music's + and filter pair. One item is a circle. Put it in a top rail with `useRailActions`.

`remote-artwork.tsx` exports `RemoteArtwork`, the one way to draw a cover from a url. It loads
through `expo-image`, cached in memory and on disk, and shows its `fallback` when the url is
unusable or fails to load. The caller sizes and rounds it with `className` or `style`. Do not use
React Native's `Image` for remote art: it has no disk cache and a failed load stays a blank box.

`floating-back-button.tsx` exports `FloatingBackButton`, the back button a pushed screen that
draws its own hero floats in the top left, and `FloatingTopButton`, the same glass button for
either top corner. `HERO_BUTTON_SIZE` is their size over a collection's hero.

`glass-surface.tsx` exports `GlassSurface`, the translucent background layer behind app-owned
glass controls and compatibility surfaces. It renders liquid glass on iOS 26, an `expo-blur` `BlurView` on anything
older, and a flat translucent card on web, all behind one component. It paints a background and
nothing else; the caller supplies size, radius, and `overflow: "hidden"`. Unclipped iOS glass paints a dark
rectangle whenever UIKit clips something above it, like the screen behind a sheet. Android copies
the radius onto its fill. Its optional
`tintColor` reaches native liquid glass and gets a translucent approximation on fallbacks.
Glass does not stack: a `GlassSurface` under another one, or under a `GlassLayer`, paints a flat
fill instead. A container whose glass is a sibling under its content (like `AnalyticsCard`) wraps
that content in `GlassLayer`. Glass popups and confirmations use the same treatment so
their foreground inputs and actions use a flat fill. The regenerate dialog over the
invite popup uses a solid card.

`glass-button.tsx` and `glass-confirm-dialog.tsx` provide regular and destructive glass actions.
`glass-pill.tsx` is a small rounded glass button with an optional icon, spinner, and chevron.
`glass-panel.tsx` is a rounded glass card whose children count as on glass. `segmented-control.tsx`
is a row of equal options on one. `ionicon-name.ts` is the shared `IoniconName` type.
Destructive actions keep neutral glass and use red foreground content. The confirmation is used
by both Account sign-out flows.

`dialog.tsx` paints form dialogs on `GlassSurface` by default. Its card-color tint and translucent
underfill keep the material legible inside iOS's full-window portal, where an untinted native glass
view can otherwise render effectively clear. Keep form structure, focus handling, and portal
behavior in this primitive rather than rebuilding a glass modal at each call site.

`glass-icon-button.tsx` exports `GlassIconButton`, a round icon button built on it. Header actions,
detail-screen controls, and every floating circular action use it. Reach for it rather than
hand-rolling another circle of glass. Close controls use `bordered={false}`; `surfaceScheme`
selects the material appearance independently of the app theme.

Pressed, `GlassButton` and `GlassIconButton` shrink a little and lay a shade over the glass
(`usePressedFill`, dark on light glass and light on dark) until the finger lifts. Opacity alone
barely shows, because native glass does not fade with a faded parent. `dialog-close-button.tsx`
exports `DialogCloseButton`, the X in a popup's top right corner, which fills a circle behind
itself while pressed; the popups built on `ModalPopup` use it.

`glass-toggle.tsx` exports `GlassToggle`, the on/off switch. The track is glass and tints with the
nav theme's notification color while on. Account settings and the query builder both use it.

Text and glass use the theme's colors everywhere. Nothing samples the background to pick black or
white ink, so a page behind them has to stay readable in both modes, which the nebula does.
Heavy rows and auto-pagination wait until the push transition settles; pagination also requires
focus.

`nebula-backdrop.tsx` exports `NebulaBackdrop`, soft SVG blobs of up to five colors behind a page.
`layout="bottom"` (the default) glows up from the lower half, for Analytics and Cadenza.
`layout="full"` spreads the blobs over the whole screen, for `TrackCollectionView` and
`DetailScreen`, which color it from their artwork (`useArtworkNebulaColors`). `layout="float"`
scatters eight smaller blobs that float a slow loop across a good part of the screen, for Social.
It is fixed to the
screen: mount it behind the scroller. Each blob slowly changes size, brightness and position on the
UI thread. Every so often a blob fades out, hands its color to the back of a shared queue
(`src/lib/color-queue.ts`) and fades back in with the one at the front, so colors move around.
There are five blobs (eight for `float`) in fixed places (fewer colors repeat). A new set of colors keeps them
mid motion and crossfades each to its new color, so stepping periods never remounts them. The
glows are see through, so they pass `Crossfade` their `alpha`, which fades the old layer out at the
rate that keeps the pair as opaque as one. Without it the overlap flashes brighter mid fade.
Under reduced motion it holds still and keeps its colors. `nebulaColor` clamps each color's lightness and
chroma per mode, so dark or neon tags still read as a soft glow.

`reorderable-list.tsx` is in `custom/` rather than `ui/` only because nothing else needs it yet.
It knows nothing about songs: `data`, `itemHeight`, `renderItem`, and an `onReorder(from, to)`.
Rows are absolutely positioned off `itemHeight` instead of measured, so dragging moves a
transform and never triggers layout, and it scrolls itself near either edge. A drag starts two
ways: a long press anywhere on the row (an up or down move before it lands fails the row, so the
list scrolls), or the first movement inside the `dragHandle` that `renderItem` gets, which wins
over a sheet's drag to dismiss. Each row's two gestures share one drag, and `dragOwner` keeps
the one that lost from resetting it. Inside an Android sheet the list only scrolls where the host
lets the sheet pass drags through (the player pager's `SheetScrollRegion`), and
`onHandleTouchChange` lets the caller hold an iOS sheet still while a finger is on a handle. Do **not** reuse the query builder's
drag code for a list: it caches drop-zone rects once at drag start, so it breaks under scroll.

`detail-screen.tsx` exports `DetailScreen`, the header and safe-area shell for most routes that
are not a tab. Its nebula comes from `artworkUrl` or `tint`, or from set `nebulaColors` for a
screen with a color of its own; with none it is the flat card color. `/artist/:id` and `/collection/:kind/:id` opt out: both draw a hero of their own
and float a `FloatingBackButton`. It draws the title, an optional `headerRight`, and a back button
(screen) or X (sheet), then renders its children in a clipped flex body below them. One
`presentation` prop (`"screen"` by default, `"sheet"` for the settings sheets, the two pickers,
and `/player`) decides the top inset and whether the body counts the bottom bars. The caller keeps
its own scrolling and bottom inset, and owes the body a definite
height (`flex-1` on the scrolling child), because a content-sized list in a sheet grows past
its box while the sheet animates. The header paints and hit-tests above the body, so a body
that gets this wrong can no longer cover the close button. It also wraps the body in `InsideSheetContext`, so
overlay insets inside it stop counting the tab bar and the compact player. With `scrollsUnderHeader` the body runs to the top edge and the
header floats over it, with a `ScrollEdgeBlur` that fades in once content scrolls under it (a
background fade on Android). The body's scroll view calls `useDetailHeaderScroll(ref)` and pads its
top by the inset it returns. `SettingsSheet` and the Library sheet use it. Every sheet route
uses it, which is what keeps them identical. An optional `artworkUrl` (and `tint` as its fallback)
puts a full nebula behind the whole screen, colored from random spots on the artwork; the
now-playing sheet and Discuss pass one.

There is no `icon` primitive. Icons come straight from `@expo/vector-icons/Ionicons`.

Config lives in `client-app/components.json` (shadcn "new-york", base color neutral, css
variables), `tailwind.config.js`, and `global.css`. Class merging goes through
`@/lib/utils::cn`. Variants use `class-variance-authority`.

### custom/

| file                           | role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `music-list/`                  | Scrollable list of `MusicItem`s, with skeletons, paging, Sort by, Group by and Show top, collapsible groups, selection, and tags. See below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `floating-bubble.tsx`          | The liquid-glass round floating action button the list and tag screens sit under.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `bottom-row-action-bubble.tsx` | A screen's one bottom action (create tag, new post) in the shared row above Search, or floating on its own.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `options-menu/`                | The song, album, playlist, and query "..." menus, on liquid glass. See below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `song-tag-editor.tsx`          | Tag editing for one song: applied state, values, adopting or removing a default tag, mutations, and dialog state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tag-pill.tsx`                 | The app tag chip. `appearance` selects solid chosen styling or a transparent outline, and `suggested` italicizes shared suggestions. Dark colors are adjusted for readable outlines in dark mode. Attribute tags keep their type icon through query negation and can show formatted values. Exports `useTagScreenColor` for surfaces built by hand, and `readableTextColor`.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `tag-selector/`                | Reusable selector with tinted clear glass on the player tab and opaque regular-glass panels in transparent single-song and bulk popups. The primary heading defaults to Your Tags but can be retitled for an action. Its tags toggle solid/outline chosen state, paginate by 20, scroll inside a box of about six rows unless `scrollableGrid` is false (the song's Tags page and popup, which scroll as one page), and switch between relevance and alphabetical order from the small funnel control. When creation is enabled, its compact + control sits beside the funnel. A selector for one song adds a separate Suggested card, while selectors for several songs omit it. Callers may include right-aligned liquid-glass footer actions. Its pure sorter supports stable single-song and multi-song priority rules. |
| `create-tag-dialog.tsx`        | Creates a tag with its name, color, and optional attribute type on the reliable glass `ModalPopup` path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `edit-tag-dialog.tsx`          | Renames or recolors an existing tag from the tag detail collection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `tag-color-picker.tsx`         | Tag color grid for creating and recoloring a tag: a `SwatchGrid` of 5 columns, the curated palette then custom slots and a +. Slots save to the account as `tag_color_swatches`. A tag keeps its color if that color is later removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `color-picker/`                | `ColorWheel` (hue and saturation wheel plus a brightness slider, in HSV), `ColorPickerModal` (the wheel, a hex field, Remove, Cancel, Done), and `SwatchGrid` (rows of circles, an optional fixed first color, editable slots, + in the last cell; hold to change or remove). Used by Appearance and tag colors.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `tag-value-dialog.tsx`         | Liquid-glass per-type editor opened when an attribute tag is applied or edited.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `option-picker.tsx`            | Liquid-glass popup list with optional sections and search, sized for a long list. Picks fields, operators and values in the advanced query builder, and what a song list sorts and groups by.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `modal-popup.tsx`              | Small popup used by options, sorting, and selection actions. Liquid glass is the default.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `new-playlist-popup.tsx`       | `NewPlaylistPopup`: asks for a name, then runs the caller's `create`. Apple Music and shared playlists both use it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `tab-stack.tsx`                | The native stack each bottom tab nests for the shared `TopRail` header. Also registers the shared detail routes, so they push inside the tab.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `top-rail.tsx`                 | Shared tab header with optional glass back button, page title, actions, and account initials.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `account-initials.ts`          | Pure email-to-initials helper, tested in `account-initials.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `coming-soon-screen.tsx`       | Data-driven preview surface used by stubbed product areas.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `toast.tsx`                    | The one toast system. `useToast().showToast(message, title?, icon?)` for a 5 second message, with an optional bold title line. `icon` is `info` (default), `success`, `error` (red text), or any Ionicons name. `startTask` / `endTaskSuccess` / `endTaskFail` for a running task such as the library sync. Rows stack at the top right, drawn by `ToastHost` at the root, slide in and out from the right, and a swipe right dismisses one (`dismissToast(id)` does the same). Do not hand roll a per-screen toast.                                                                                                                                                                                                                                                                                                        |
| `artwork-mosaic.tsx`           | `ArtworkMosaic`, one cover or a 2x2 grid of up to four. Query results and saved query rows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `search-field.tsx`             | `SearchField`, the one search bar: every search in the app uses it, with its own placeholder and handlers. `size` (`md`, `sm`) and `surface` (`glass` on a page, `outline` on a panel or popup, `control` for the neutral filled query palette search). Draws its own placeholder so it centers like the typed text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `collection-list.tsx`          | Paged album or playlist rows. Owns screen scrolling. Rows open the collection with the zoom, or call `onSelect` when picking.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `artist-list.tsx`              | Paged artist rows and the sideways artist rail. Rows open the artist with the zoom.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `track-collection-view.tsx`    | Shared artwork, actions, metadata, and track-list surface for query results, collections, and artist top songs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `marquee-text.tsx`             | One line of text that scrolls sideways only when it is cut off. Still with reduce motion on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `reorderable-list.tsx`         | Generic fixed-row-height drag-to-reorder list.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `media-player/`                | The mini player and now-playing sheet body. See [custom/media-player/README.md](custom/media-player/README.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### custom/music-list/

| file                               | role                                                                                                                                                                                                                  |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.tsx`                        | The `MusicList` itself. Owns paging, group headers, selection, density, and the modals.                                                                                                                               |
| `music-list-item.tsx`              | One row, plus `MusicListItemSkeleton`.                                                                                                                                                                                |
| `tag-fade-rail.tsx`                | Overflow-aware horizontal tag rail whose alpha mask preserves the surface behind it. Taps and long presses act on the row; horizontal drags scroll its tags.                                                          |
| `row-tags.tsx`                     | The list's tag reads and a per-list store rows read their own song from, so a tag response re-renders only the rows it changes.                                                                                       |
| `music-list-arrange-sheet.tsx`     | The Sort by / Group by / Show top button and its sheet, picking any tag from a searchable `OptionPicker`, and a number field for Show top. Collection screens keep the button in the bottom row beside the assistant. |
| `music-list-section-header.tsx`    | A group's header, which opens and closes it.                                                                                                                                                                          |
| `list-windows.ts`                  | The pure row math: an open group's rows 50 at a time, when a group shows more, and which rows' tags to read. Tested.                                                                                                  |
| `music-list-action-button.tsx`     | One button in the selection toolbar.                                                                                                                                                                                  |
| `music-list-selection-toolbar.tsx` | The bar that slides up while rows are selected.                                                                                                                                                                       |
| `use-music-list-selection.ts`      | Selection state, haptics, and pruning. Tested in `use-music-list-selection.test.ts`.                                                                                                                                  |
| `selection-utils.ts`               | `reduceMusicListSelection`, the pure reducer behind the hook.                                                                                                                                                         |
| `types.ts`                         | `MusicListProps`, `MusicListArrangement`, and the section types, so callers do not import from `index.tsx`.                                                                                                           |

Multiselect registers its panel in the shared bottom overlay, but renders its Apply and Remove tags
popup from the screen: the overlay hides while the keyboard is up, so a popup with a text field
inside it would hide and drop focus as soon as the field was tapped. Sort and the plus on Library Tags (`BottomRowActionBubble`) use
`useBottomRowActionButton`; sources own their dialogs while the foreground host owns placement.
See [media-player](custom/media-player/README.md) for stacking, visibility, and animation rules.

The list never sorts anything itself. `arrangement` only draws the Sort by / Group by / Show top control;
the caller has the backend order the whole list (`@/lib/arranged-track-list`) and hands back the
songs in order, or `sections`, one collapsible header per group. A grouped list ignores
`pagination`, since each open group loads its own songs, and keys its rows by group too, because
one song can turn up under two ids in two groups. An open group shows its first 50 songs and
50 more each time the screen nears the last one shown (`list-windows.ts`), so a group of a
thousand songs costs about what one of fifty does to open, close, or keep open; closing it starts
it over at 50. Show top keeps only the first songs in the sort's order (the list's own order when
unsorted), and a grouped list groups just those; the backend does the cutting too, and a limit
alone counts as arranged. Four screens offer it: Library Songs, Query
results, a tag, and an album or playlist. Analytics, search and the artist page do not.

A sorted list leads every row's tag rail with the tag it is sorted by (`@/lib/sort-lead-tag`), so
the value the list is sorted by is always in view: the row's own pill moved to the front for a
user, activity, or suggested tag (read and shown even with that kind turned off), or for a
metadata tag the same pill the song's Metadata Tags show (`metadataTagPills`), with the value
the backend stores, from `arrangement.sortValues`. Title
and artist lead with nothing, since the row shows them, and grouping alone leads with nothing,
since the header says the value.

Paging is opt-in. Pass `pagination` to get `onEndReached` plus footer skeletons, or `null` for a
list that is fully loaded up front, like a tag's songs or a query's results.

Multi-select is opt-in too, via `multiSelect`. Selection is scoped to what is currently
displayed: if paging or a filter drops a row, its id is pruned. A long press starts a selection,
a tap toggles one, and clearing everything leaves selection mode. Pinching the list toggles
compact rows; pass `compact` and `onCompactChange` to control that from outside. Every selection
toolbar includes Apply tags and Remove tags. Both open a transactional multi-song `TagSelector`:
Apply omits tags already present on every selected song, while Remove lists only tags present on at
least one selected song and starts with none chosen. Neither writes until its confirmation button
is pressed. Apply may create a tag; Remove deliberately cannot. When Apply has exactly one selected
song it also offers that song's Suggested card.
Callers can replace that default through an ordered, discriminated action list. Each entry names a
built-in behavior (`add-to-queue`, `apply-tags`, or `remove-tags`) or wraps a custom action, so
labels never double as behavior identifiers. The tag detail screen uses this to show Apply other
tags, Remove this tag, then Add to Queue in an explicit order. Removing the open tag updates its
song list after the batch write.

Rows use the query-revamp spacing, artwork alignment, skeletons, and solid-color `TagPill`
appearance. `mostRelevantTags` places matching names first in every row, in the supplied order.
Other tags are ordered by how many songs in the user's library carry them, then by stable name and
ID tie breakers. Filled user tags and unfilled shared default tags share that order; `index.tsx`
reads both with batched requests. Those reads use stable 25-song chunks so appending a page does
not refetch tags for every earlier page. Do not replace them with one growing all-song request.
Default-tag reads are skipped for multi-song selection and remove-only workflows; only visible
row tags and the single-song Apply Suggested panel need them. Activity tags (My Plays and the rest) show only when a
caller passes `activityTagIds`: those tags go first, with the song's value, and `index.tsx` fetches
them in a third batched request. Only query results do that, with the activity tags their query
filters on. The horizontal rail can be dragged to inspect tags beyond the trailing fade without
playing the song. The density gesture changes row size without switching back to the older
translucent pill design. Selected rows use a light foreground
tint with alpha instead of an opaque replacement color, so artwork gradients remain visible. The
list footer always reserves two current row heights after the existing player or selection-toolbar
clearance, so the final song can scroll fully above the compact player. The
floating selection toolbar and its overflow popup are liquid glass. The toolbar uses the same
screen-aware bottom anchor as the sort bubble, so native tab and player insets are not counted
twice. Tag actions keep the selection, and the toolbar stays open at zero selected songs until
closed or swiped away. Every selection offers Add to playlist and the favorite actions that
apply to its songs. Request all sends selected catalog songs to a live session when the
member can suggest. Row artwork, metadata, tag rails, and tag pills are memoized away from selection-only
updates. The entrance transition also uses a weighted row-plus-tag cost and snaps directly into
selection mode for tag-heavy lists, avoiding simultaneous animation of many masked rails.
Initial loading placeholders are capped to one screenful. A server result count must never become
an unvirtualized number of mounted skeleton rows.
`trackMenuActions` appends caller actions to the shared `SongOptionsMenu`; do not restore
the deleted list-specific track menu.

`collection-list.tsx` is deliberately not `MusicList`. Sorting, multi-select, tagging, and the
song options menu all describe songs; none of them mean anything for an album, so the collection
list is its own small component rather than `MusicList` with five features switched off. It does
reuse `MusicListItemSkeleton` for its loading rows.

`artist-list.tsx` is the same idea for artists, which are `ArtistItem`s and not `MusicItem`s at
all. It draws round artwork, since that is how every music app draws a person. `/artist/[id]`
reads the catalog, so an artist without a `catalogId` (no `artistRoute`) renders inert instead of
opening an empty screen. `ArtistRail` is the horizontal form, for a section
sitting above a list that owns the scroll.

`zoom-tile.tsx` exports `ZoomTile`, a pressable that opens an href with the iOS 18 zoom growing
out of its `artwork`, through `Link.AppleZoom`. With no href it is a plain pressable.

On iOS, overflowing tag rails use `MaskedView` with a fixed-width opaque-to-transparent trailing
mask. Android uses the ScrollView's own `fadingEdgeLength` instead: a `MaskedView` there draws the
rail into an offscreen bitmap that can come up black while the screen animates away, a black box
around the tags. The native fade is drawn as transparency too, so it keeps the surface behind.
Rails that fit skip it: a mask makes iOS draw the row offscreen on every frame it moves, which on
every row cost the whole app its frame rate. The widths live in refs and only whether they
overflow is state, so a rail renders again at most once. Do not replace the mask
with a gradient painted in a theme color: rows also sit over artwork tints, so no single fill
color can match every screen.

`MusicList` is a `FlashList`, wrapped by Reanimated so `useScreenScroll`'s worklet handler attaches
to it. It renders only rows on screen plus a short way past them and reuses row slots, so a row's
React key changes only on the density pinch; anything a row holds for one song is tied to that
song (the artwork remembers which url failed, rather than a failed flag). Loading renders inside the list too,
placeholder rows where the empty message goes, so the background and header are there from the
first frame and the header is never rebuilt when the rows land. `FlashList` wraps its `ScrollView` in a container view, so the list
supplies its own scroller through `renderScrollComponent` with `ScreenScrollMarker` inside it: the
marker needs the `ScrollView` as its only child and asserts otherwise.

Tag-read window IDs live in `music-list/list-windows.ts`, a monotonic external store consumed only
by `RowTagSource`. Advancing that window while scrolling does not update `MusicList` state
or rebuild its FlashList children and viewability callbacks. Previously, each expansion of
the read window caused a list-wide render.

Tags never live on `MusicList` itself. `RowTagSource` runs the tag reads and pushes them into a
per-list store, and each row subscribes to its own song (`useRowTags`). The reads cover the rows
near the screen, a few dozen ahead, plus the selected songs, not every song on show: suggested
tags are written by an LLM the first time a song is asked about, so a long list must not ask for
hundreds at once. A song once read stays read for as long as the list is up. A tag response re-renders
the rows whose tags changed, not the list. The selection toolbar renders inside `RowTagSource`,
since it needs the same reads.

`TrackCollectionView` owns the standard header, play/shuffle row,
caller-supplied simple glass options, and the `MusicList`, over a full `NebulaBackdrop`.
Collection routes pass a complete count/duration line into the hero after their last page
loads. Album metadata and playlist creator lines are kept separate by
`track-collection-utils.ts`. Routes can
supply pagination, playback overrides, one fallback color for the nebula (or its colors outright),
close controls, and opt the standard header into the device's top safe area. One cover gets a
`BlendedCover`; several covers or none stay a centered mosaic tile. The nebula is colored from
random spots on the cover, or on the mosaic's covers. `useCollectionArtworkTint` selects one
representative four-cell sample for the mosaic and its Oklab-averaged fallback color. Routes can also
append actions to each track's shared options menu; the tag detail uses that to preserve Remove this
tag. A caller can replace the standard title row, which the tag detail does with `TagPill` and its
song count. `belowActions` draws under the play row without replacing that header.

On Android a pushed screen does not start its open animation until its first frame is built, so
`TrackCollectionView` keeps that frame light until the push lands (`useOpenTransitionSettled`):
the header and still skeleton rows in a plain view, with no `MusicList`, no cover glow, and no
nebula. Mounting the list, the glow, or pulsing skeletons there made the tap lag. The real list
then mounts empty and gets its rows a frame later; mounted with rows already in it, FlashList laid
them out wider than the screen.

`BlendedCover` is a centered squircle cover (continuous corners) over a blurred, enlarged copy of itself that bleeds 56pt
out past every edge. One SVG mask fades the copy with distance from the cover (a linear ramp per
side, a radial ramp per corner, same eased stops), so the bleed is a soft rounded square with no
lines at its border. It takes only the cover's square in layout. It is memoized and rasterized: keep its props
stable. Artist uses its custom hero and albums
rail through the header/footer inputs, while album and playlist details use the standard layout
and open `CollectionOptionsMenu` from a supplied option.

On a pushed screen `TrackCollectionView` waits for the open transition
(`useOpenTransitionSettled`) before drawing its rows. On Android the fade cannot start until the
new screen's first frame is laid out, so that frame is the tint, a plain cover, and the title. The
list, the blurred cover, and the nebula mount when the fade ends. iOS still shows the header and
placeholder rows during the open, because the zoom transition needs the cover as its target. Rows
built during the push run on the main thread the animation needs, and with a prefetched first page
they used to arrive mid-animation and stutter it.

`MusicList` takes a `header` for exactly that case, and a `footer` for the other end. It also
reports its content size through `onContentSizeChange`, which is how the artist screen sizes a
backdrop to its own content rather than to the screen. It owns its
own `FlashList`, so anything above the first row or below the last has to go inside it rather than
beside it. The search tab's Artists section is the header's current user; `RecentlyListenedGrid`
takes a `header` for the same reason. The artist screen uses both at once: the artist image as
the header, the albums rail as the footer. The footer sits below the pagination skeleton, so a
paging list keeps loading into it.

`renderAccessory` puts something on each row between the song and its options button, which is how
the Analytics tab shows a play count on a ranked list. It is opt in: without it a row renders
exactly as it did before the prop existed, so library, search and the collection screens are
unaffected. The row is memoized on shallow props, so a new accessory updates on its own. Note the
row's right side also carries the shifted options button next to a masked tag rail whose fade is
sized from the space left over, so a wide accessory eats into the tags.

Top-level `MusicList`, `CollectionList`, `ArtistList`, and coming-soon scrollers fill and sit
directly inside `@/lib/screen-scroll-marker`. This lets the native tab stack locate a full-height
scroll view for inset, scroll-to-top, and tab-bar/accessory minimization.

### custom/options-menu/

| file                          | role                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `song-options-menu.tsx`       | `SongOptionsMenu`. Favorite + Share, then Modify Tags, Add to Playlist, Play Next, Add to Queue, Go to Album, Go to Artist, and Discuss. Discuss opens `/discuss/:songId` for that song and does not change playback. Modify Tags swaps the menu for an inline selector popup. Self-contained from just a `track`; used by list rows and the now-playing sheet. |
| `collection-options-menu.tsx` | `CollectionOptionsMenu`. Favorite + Share for the album/playlist itself, then Play Next / Add to Queue against its songs. Used by `/collection/[kind]/[id]`.                                                                                                                                                                                                    |
| `query-options-menu.tsx`      | `QueryOptionsMenu`. Favorite, then Play Next / Add to Queue against the results, then Save query or, once saved, Rerun query and Open in query builder.                                                                                                                                                                                                         |
| `favorite-share-row.tsx`      | `FavoriteShareRow`, the icon row + divider both menus lead with. Generic over the target type.                                                                                                                                                                                                                                                                  |

Both menus render through the liquid-glass default in `ModalPopup`. `SongOptionsMenu` takes an
optional `navigate` (defaulting to `useOpenScreen`), so the now-playing sheet can dismiss
itself before opening full-screen destinations. Discuss is one of those: `/discuss/:songId`.
Modify Tags does not navigate. It replaces the
options popup with a `TagSelector` popup for that song.

Gotchas carried over from before the two "..." menus were merged: `SongOptionsMenu` resolves the
song's artist (for Go to Artist) as soon as it mounts, which is only while the menu is open, so
nothing above it costs a catalog lookup on every song that plays; Go to Artist is disabled for a
library-only song, which has none. `useArtistPreview` shares the destination's SWR and image
caches to warm artist details, portrait color, and artwork while the menu is open.

## Connects to

- `@/lib/utils::cn` for class merging, everywhere.
- `@/lib/routes/*` and `@/lib/playback` from `custom/` only.
- `@apple-musickit` for the `MusicItem` type.
- `@rn-primitives/portal`'s `PortalHost`, mounted in `src/app/_layout.tsx`, is what dialogs and
  modals render into.

## Gotchas

- Styling is mixed. Newer files use nativewind `className`, some older ones use `StyleSheet`.
  Use `className` for anything new.
- Anything portal-based (dialogs) needs `PortalHost` mounted, which happens in the root layout.
  It will render nothing if you host a screen outside that tree.
- Native tabs inset scroll content themselves. App-owned floating actions and compatibility
  surfaces use `@/lib/screen-overlay::useScreenOverlayInsets` for extra clearance.
- Every theme color comes from `@/lib/theme/tokens.ts`. Classes (`bg-card`, `text-brand`) read it
  as CSS variables, JS through `useAppTheme().colors`. `brand` is the user's accent; `accent` is
  shadcn's neutral pressed color. A new color goes in `tokens.ts`. If a class needs it, also add it
  to `CSS_TOKENS`, `global.css` (checked by `tokens.test.ts`) and `tailwind.config.js` (not
  checked).
- Never put a `className` and a `style={({ pressed }) => ...}` function on the same `Pressable`.
  Nativewind folds the class into `style`, `Pressable` then sees an array rather than a
  function, and it stops tracking the pressed state, so the feedback silently dies. Use
  `active:opacity-*` instead. Same rule for the width and height of a sized pressable: put them
  on a wrapper view, not next to a class.
- `tailwind.config.js` only scans `src/app`, `src/components`, `src/features`, and `src/lib`.
  A class used nowhere but an unscanned file compiles to nothing and renders as no style at
  all. It still typechecks and still lints.

---

Touching files in this directory? Update this README in the same change.
See [../../../AGENT_GUIDE.md](../../../AGENT_GUIDE.md).

Gesture handlers use the Gesture Handler 3 hook API (`usePanGesture`, `useTapGesture`, and
composition hooks). Use `event.canceled` in deactivation/finalization callbacks; a canceled
gesture must not commit a drop or seek. Reorderable rows use virtual detectors under a
list-level intercepting detector to retain the handler when their native views move.

ModalPopup resets inherited glass context because its native modal is a separate surface.
Options menu dividers use translucent foreground contrast in both themes.

Creating or adopting an attribute tag in a song editor asks for a value before applying it.
Bulk tagging also prompts before selecting an attribute tag, then applies that value to each selected song on confirmation.

Holding an owned selector tag gives a medium haptic and opens a narrower menu with rename, color, and red delete actions, the library tag menu icons, and a centered tag pill. Selector outlines are 1.5 points. Suggested tags keep their existing behavior.

`duration-input.tsx` provides the shared hours/minutes/seconds wheel using react-native-timer-picker on iOS and Android. Tag value dialogs and both query builders use it; the API receives milliseconds. Holding a song starts a drag selection. Each drag previews a span from its starting song; reversing shrinks that span while retaining selections from earlier gestures. Dragging and holding near the viewport edges scrolls the list, ramping linearly to 1500 points per second at either edge. A list-level detector survives row recycling; measured layouts include group headers.

The duration wheel uses a transparent masked fade, centered in a compact glass popup.

Compact duration inputs use a short muted placeholder that fits beside query operators.

## Explicit nebula palettes

`NebulaBackdrop` normally normalizes artwork lightness for readability. Admin
passes `preserveColors` for its designed accent/OKLab palette; other screens keep
the default normalization.

`tag-shelf.tsx` shares the artwork tag tiles between Search and Library Tags, ordered by song count descending. `useSortedUserTags` and `useTagTiles` let the Search carousel draw the same tiles in pages. Holding a tile gives a medium haptic and opens the shared tag management popup. Library can filter the shelf by a case-insensitive name substring.
