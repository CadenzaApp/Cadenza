# library

The library index and the category views in its tab-local stack. Modeled on Apple Music: the
library screen is a short list of category rows rather than a wall of songs. Which rows appear is
the user's choice.

## Files

| file                          | role                                                                                                                                                                                                                                                           |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `categories.ts`               | `LibraryCategory`, the display order, labels, and icons. No React.                                                                                                                                                                                             |
| `library-categories.tsx`      | `LibraryCategoriesProvider` / `useLibraryCategories`. Which rows show.                                                                                                                                                                                         |
| `category-row.tsx`            | One row of the index. Pushes a normal view in the Library tab stack.                                                                                                                                                                                           |
| `library-category-screen.tsx` | Picks the body for a category and sets the title.                                                                                                                                                                                                              |
| `library-list-header.tsx`     | `LibraryListHeader` (search field, Play and Shuffle, then an optional `below` slot) and `useLibraryListSearch`, the debounced term.                                                                                                                            |
| `library-list.tsx`            | `LibraryList` and `LibraryListRow`: switch, search, Play and Shuffle, then rows. Shared playlists and Queries both use it, so they lay out the same.                                                                                                           |
| `library-songs.tsx`           | Songs: library plus tagged songs by default, with a Songs settings menu to select the Apple Music library alone.                                                                                                                                               |
| `library-collections.tsx`     | Albums or Playlists, or the ones matching search. Albums can be played whole.                                                                                                                                                                                  |
| `library-playlists.tsx`       | Playlists: Your playlists or Shared playlists, over `LibraryCollections` or `SharedPlaylistsList`. The rail has + (a new Apple Music playlist) for yours, + and Enter code for shared.                                                                         |
| `library-view-switch.tsx`     | `LibraryViewPager`, the sliding underline tabs for Playlists and Queries, with the selection kept in the `view` param for deep links.                                                                                                                          |
| `library-artists.tsx`         | Artists, or the ones matching search.                                                                                                                                                                                                                          |
| `saved-queries-view.tsx`      | Queries: the user's saved queries, or only the ones shared on their profile on `LibraryList` (+ in the rail goes to the Cadenza tab), favorites first, each with its saved cover. A row opens its stored songs on `/query-results`; the trash icon deletes it. |
| `play-queue.ts`               | `mapInOrder` and `concatUnique`, for one queue built from several lists. Tested.                                                                                                                                                                               |
| `use-play-lists.ts`           | `usePlayLists`: Play and Shuffle across many song lists (saved queries, shared playlists). Reads them a few at a time, each song once, at most 500.                                                                                                            |
| `recently-listened.tsx`       | `RecentlyListenedGrid`, the artwork grid that owns the index scroll. Tiles open their destinations with `ZoomTile`.                                                                                                                                            |
| `use-recent-listening.ts`     | Builds the grid from the signed-in user's counted plays and resolves artwork and destinations.                                                                                                                                                                 |
| `tags-view.tsx`               | Every tag as a shared artwork tile, sorted by song count descending, opening `/tag/:tagId`. The Tags category's body.                                                                                                                                          |

## How it works

Albums opens the full catalog track list when Apple provides a catalog match, with the
library copy as a fallback. Favorited albums appear before the rest, with a star on their
covers. The album's More options menu toggles its Apple Music favorite status.

Six categories: `playlist`, `artist`, `album`, `song`, `query`, `tag`. `LIBRARY_CATEGORY_ORDER` is the
display order and is the only place that order is written down.

```
/library               the index: a CategoryRow per enabled category, then RecentlyListenedGrid
  -> /library-categories          toggles which categories are enabled
  -> /library/category/:kind      normal tab-stack category view
       -> /collection/:kind/:id   one album's or playlist's songs
       -> /artist/:id             one catalog artist, image on a nebula
       -> /tag/:tagId             one tag's songs
       -> /query-results          one saved query's stored songs
```

The category destinations stay inside the Library tab's native stack. They use the shared top
rail with a back arrow, keep the native tab bar mounted, and therefore keep its bottom player
accessory visible when playback starts. Album, playlist, artist, and tag details remain separate
resource routes when a row inside a category opens one.

`LibraryCategoriesProvider` is mounted in `src/app/_layout.tsx`, above the navigator, because the
screen that reads the selection and the sheet that edits it are separate routes. The selection is
persisted in `AsyncStorage` under `cadenza.library.categories`; a bad or missing value falls back
to all of them enabled.

The stored value records both what is enabled and which categories existed when it was written.
A category the user was never offered cannot have been deliberately turned off, so it comes back
enabled instead of silently missing for everyone who saved a selection before it shipped. The
legacy shape was a bare array, and `LEGACY_KNOWN_CATEGORIES` is what it was choosing among.

`/library/category/:kind` is one screen for every category, and each category is its own body
component, so only the open one reads anything. Tags has an immediate, case-insensitive name search above its artwork tiles. Every other list starts with
`LibraryListHeader`, inside the list so it scrolls with the rows, the way Apple Music lays it out:

| category  | search                                                                              | Play / Shuffle queue                                            |
| --------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Songs     | title/artist/album when Include all with tags is on; Apple library search otherwise | search results loaded, else the current scope in list order     |
| Albums    | Apple library search                                                                | every song of every album loaded or matched, in list order      |
| Playlists | Apple library search                                                                | none                                                            |
| Artists   | Apple library search                                                                | none                                                            |
| Queries   | by name, on the phone                                                               | each query shown rerun, the user's own songs first, at most 500 |

Songs render through `MusicList` with sorting, grouping, and paging. Its top-rail settings
menu has Include all with tags, on by default. `library-song-preferences.ts` saves the choice per
account on this device with AsyncStorage. Like query builder settings, React state drives
the open view immediately; failed writes restore the previous value. On, `library-song-source.ts` uses the
backend's `libraryOrTagged` scope, never the unrestricted catalog. Search matches title,
artist, or album within that scope. The unarranged list follows library-sync and tag
invalidations; sorted lists retain their stable snapshot. Off, the plain list and search
use Apple Music directly, and sorted/grouped queries use the backend's library-only scope.
Sort by and Group by hide during search. List headers stay mounted while pages load.

Playlists and Queries use `SlidingTabPager`, the underline-tab style used on Social and
profiles. The selector stays above the sliding panels; the underline follows the drag.
Both panels stay mounted, preserving search text and scroll position. The `view` route param
still opens either panel directly. Only the active panel owns rail buttons, scroll-to-top,
and playlist pagination; the top rail stays visible above the fixed selector.

Queries come from `GET /saved-queries`, saved from the "..." menu on a results screen. A saved query
holds the songs it matched when saved, not a live result. Rerun query in the same menu replaces
them, and Open in query builder loads the query into the Cadenza tab's builder to make a new one
from it (see [../cadenza/README.md](../cadenza/README.md)). With Update saved queries on (Account, Listening), tagging a song adds it to any saved query
it now matches. Play and Shuffle on the list queue the stored songs.

Album and playlist details render through the shared `TrackCollectionView`. The route supplies
pagination, an artwork-derived fallback color for the nebula, current playback state, and its rich
collection options menu. Artist details use the same track surface with a `BlendedCover` of the
portrait and an albums footer. Query results use the standard mosaic header and add their Save
action through the same options input. Tag details also use the mosaic, tag pill and song count as
the title, and supply their tag color as the nebula's fallback. Tag details also offer options to
rename, recolor, or delete the tag.

An artist row opens `/artist/:catalogId`, the same catalog artist screen the player's `...` menu
reaches. A library artist Apple knows no catalog equivalent for has nowhere to go, and
`ArtistList` disables it.

`RecentlyListenedGrid` starts with the 15 newest distinct songs and the five newest playable
query or playlist sources. It folds two or more songs from the same album into one album tile
dated by the newest of those plays. It shows up to four standalone songs, then up to four
albums, queries, or playlists sorted by recency. Additional standalone songs fill the grid
up to ten tiles total. Saved query matches open the saved results, where the options menu can
rename the query. Albums show the artist and release year when available.
Every tile also shows the time since its latest counted play on the artwork.
Favorited songs, albums, Apple Music playlists, and saved queries show an accent-colored
star beside that time. Song tiles open the album and scroll to the highlighted song.

The grid is the library screen's scroll container, with the category rows passed as `header`. Its `FlatList` is the
direct child of `ScreenScrollMarker`, which registers the list through the nested native stack so
scrolling can minimize the native tab bar and move the player inline.

## Connects to

- `@/lib/musickit-hooks` for the library reads, their `*SearchPages` searches, and
  `readSavedLibrarySongs` / `readAllCollectionSongs` for Play. Songs queues the whole library
  from the copy the library sync saves on the device, in Apple's order (newest additions first
  on iOS, by title on Android), so it makes no Apple requests; it walks Apple Music with
  `readAllLibrarySongs` only while nothing is saved yet.
- `@/lib/play-all::usePlayAll` for Play and Shuffle.
- `@/lib/routes/saved-queries` for Queries.
- `@/components/custom/artist-list::ArtistList` for the Artists category body.
- `@/lib/routes/tags::useUserTags` from `tags-view.tsx`, which fetches its own tags.
- `@/components/custom/collection-list`, `track-collection-view`, and `music-list` for the bodies.
- `@/lib/album-route::useAlbumRouteForTrack` from `recently-listened.tsx`, to open a song's album with its row highlighted.

## Gotchas

- A new category means a variant in `LibraryCategory`, an entry in `LIBRARY_CATEGORY_META`, a
  place in `LIBRARY_CATEGORY_ORDER`, and a case in `CategoryBody` in `library-category-screen.tsx`.
  The type makes all four fail loudly if you miss one. Do not touch
  `LEGACY_KNOWN_CATEGORIES`: it is a record of what already shipped, not a list to keep current.
- Tags used to be a segmented view on the Cadenza tab. That switch is gone; Cadenza is only the
  query builder now.
- Category views must remain under `(tabs)/(library)/library`; moving them back to the root stack hides the
  native tab controller that owns both the tab bar and iOS bottom player accessory.

---

Touching files in this directory? Update this README in the same change.
See [../../../../AGENT_GUIDE.md](../../../../AGENT_GUIDE.md).

Expanded Songs results deduplicate library and catalog aliases of the same recording,
including sorted/grouped rows and playback queues. Different recordings keep separate IDs.
