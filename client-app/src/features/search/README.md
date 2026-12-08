# search

The Search tab. Two states, the way Apple Music's is: a browse page, and a focused search
screen you get by tapping the field. Apple's browse page is editorial categories, which we have
no catalog for, so ours is the user's own things: tags, saved queries, and playlists.

## Files

| file                                    | role                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `search-scope.tsx`                      | `SearchScopeToggle` and the `SearchScope` type. Apple Music vs Library.                                                                                                                                                                                                                                                                          |
| `search-landing.tsx`                    | `SearchLanding`, the unfocused body. The three shelves, and where their headings go.                                                                                                                                                                                                                                                             |
| `search-shelves.tsx`                    | The six-tag grid and the manually swiped query and playlist shelves.                                                                                                                                                                                                                                                                             |
| `search-recents.tsx`                    | `SearchRecents`, the focused body before a search runs.                                                                                                                                                                                                                                                                                          |
| `search-artists.tsx`                    | `SearchArtists`, the Artists section above the results.                                                                                                                                                                                                                                                                                          |
| `recent-searches.ts`                    | `useRecentSearches`, the recents list over `AsyncStorage`. No UI.                                                                                                                                                                                                                                                                                |
| `recent-searches-section.tsx`           | `RecentSearchesSection`, the recents rows plus the Clear control.                                                                                                                                                                                                                                                                                |
| `../../components/custom/tag-shelf.tsx` | `TagShelf`, the user's tags as a two-up grid of colored tiles; `useSortedUserTags` and `useTagTiles` give the same order and tiles to the Search shelf. Each is a gradient of the tag's color with up to three of its album covers fanned in the corner (`cover_urls` from `GET /tags`, no Apple requests), or its type's icon when it has none. |

## How it works

`src/app/(tabs)/(search)/search/index.tsx` owns the state: the term, the scope, and one `focused` boolean.

```
unfocused   top rail, an inert field, SearchLanding (Tags, Queries, Playlists shelves)
  tap the field
focused     rail hidden, field + close button, scope toggle, SearchRecents
  submit
focused     same top, MusicList of results for the active scope
```

### The shelves

Top to bottom: Your Tags, Recent Artists, Recent Queries, Recent Playlists, Recent Albums. Each heading is a button with a chevron
that pushes `/search/library/:kind` (`tag`, `query`, `playlist`), the Library category screen on
the Search stack, so back returns to the shelves.

- Tags show the first six tiles in the Tags page's order (most songs first), three rows of two.
  Holding a tile edits the tag.
- Queries and playlists use Analytics' `ShelfTile` in a manual `PeekCarousel`, two tiles and
  half of the next. Playlists include shared and Apple Music library playlists. Search loads
  more Apple Music pages while they could change the preview and shares the Library cache.
- Both swipe rows sort by the latest counted play in `GET /analytics/source-playback`. Each tile
  shows how long ago that was on the artwork. Items with no recorded play come last. The
  shelves show up to twelve tiles, with the heading opening the full Library category.
  Saved query history uses the saved id. Older plays are matched by name, query tree, and
  suggested-tag setting.
- The artist and album rows use the same playback read in most recent order. All recency shelves
  share the Library's blurred artwork badge. Favorited albums, Apple Music playlists, and saved
  queries show an accent-colored star beside the time. Recent Queries requests only saved
  queries with available tag references.

Focused hides its nested stack header with `navigation.setOptions({ headerShown: false })`,
suppresses the native tab bar and compact player with `useSuppressBottomBars`, and pays the top
safe-area inset itself. The suppression also checks navigation focus. Closing restores the header
and bars, clears the term, and clears both scopes' results.

The unfocused field is wrapped in a `Pressable` with `pointerEvents="none"` over it, so a tap
changes state rather than opening the keyboard under a layout that is about to move. There is
no submit button. The return key searches, which is what Apple does.

Scope goes through `useCatalogSongSearch` or `useLibrarySongSearch`; both present the same
surface, so the screen reads one set of results off whichever is active and renders a single
`MusicList`. Switching scope re-runs the current term in the other one.

Artists come from `useCatalogArtistSearch` or `useLibraryArtistSearch`, picked off the same
scope, and render as `SearchArtists` handed to `MusicList` as its `header`. `MusicList` owns its
scroll container, so the section cannot be a sibling above it. The section draws nothing when
the term matched no artists, so a songs-only result looks exactly as it did before. Tapping a
tile pushes `/artist/:catalogId`.

The artist hooks take the term as an argument rather than holding it the way the two song
searches do. The screen keeps one `submittedTerm` for them, set on submit: `term` changes on
every keystroke, and keying off it would refetch mid-typing.

A recent entry is either a query or a song. Artists are not recorded; the rows are a
hand-written non-`MusicItem` list and a third variant has not been needed yet.

```
{ kind: "query", id: "query:<lowercased text>", at, text }
{ kind: "song",  id: "song:<songId>",           at, songId, title, artistName?, artworkUrl? }
```

The screen records a query on submit and a song on tap, through `onTrackPressOverride`, which
also plays it exactly as the default would. Recording something already in the list moves it to
the front rather than duplicating it. The list is capped at 20, newest first, and persisted
under `cadenza.search.recents`; anything that does not parse back is dropped whole.

A song entry keeps only the fields its row draws. Caching a whole `MusicItem` would go stale and
then lie about ids we try to play, so tapping one fetches the real track with
`MusicKit.getSongInfo` first.

## Connects to

- `@/lib/musickit-hooks::useCatalogSongSearch` and `::useLibrarySongSearch`, plus
  `@/lib/playback::usePlaybackCommands`, all from the screen.
- `@/lib/routes/tags::useUserTags` through `../../components/custom/tag-shelf.tsx`. Same SWR key as
  Library > Tags, so it is one request.
- `@/lib/routes/saved-queries::useSavedQueries`, `@/lib/routes/shared-playlists::useSharedPlaylists`,
  and `@/lib/musickit-hooks::useUserPlaylists` for the other two shelves, the same keys as the
  Library pages, so opening a heading reads nothing again.
- `@/features/analytics/ShelfTile` for the tiles and `@/features/shared-playlists` for shared artwork.
- `@/components/ui/glass-surface` and `@/components/ui/glass-icon-button` for the field, the
  scope toggle, and the close button.
- `@/components/custom/tag-pill::readableTextColor`, to pick black or white on a tag color.
- `@/lib/screen-scroll`, `screen-scroll-marker`, and `screen-overlay` for tab-press scrolling,
  native tab minimization through the nested stack, and bottom clearance.

## Gotchas

- The glass in `SearchField` is an absolutely positioned layer behind the content, and the
  wrapper owns the height, the radius, and the clip. A native glass view handed children and no
  size of its own collapses instead of laying them out, which is exactly how the field ended up
  a stub with invisible text the first time.
- The field is a bare `TextInput`, not `@/components/ui/input`. That primitive is a bordered,
  filled form field and every base class would have to be fought.
- `useRecentSearches` holds local state, so calling it twice gives you two lists that drift.
  The screen calls it once and passes the pieces down.
- `SearchRecents` deliberately skips `useScreenScroll`. The native bar is suppressed throughout
  focused Search, and a tab press cannot target the hidden screen.
- The recents rows are a hand-written list, not `MusicList`. Half of them are plain text and
  none of them are a full `MusicItem`, so sorting, tagging, and multi-select mean nothing here.
  `CollectionList` is the same call.
