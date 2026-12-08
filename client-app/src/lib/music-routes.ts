import type { ArtistItem, MusicItem } from "@apple-musickit";

/**
 * Hrefs into the resource screens, built in one place.
 *
 * These routes carry more than an id: the title and the artwork color are
 * passed along so the screen can draw its header and paint itself before its
 * own fetch lands. That is a params object worth exactly one definition rather
 * than one per caller.
 */

type CollectionRoute = {
    pathname: "/collection/[kind]/[id]";
    params: {
        kind: string;
        id: string;
        title: string;
        artistName?: string;
        artworkColor?: string;
        artworkUrl?: string;
        artworkUrlLarge?: string;
        /** A song on it to jump to and highlight. */
        highlight?: string;
        /** The collection to show instead when `id` will not load. */
        fallbackId?: string;
    };
};

/** The songs inside one album or playlist. */
export function collectionRoute(collection: MusicItem): CollectionRoute {
    const libraryId = collection.libraryId;
    const catalogAlbumId =
        collection.resourceKind === "album"
            ? (collection.catalogId ??
              (isLibraryId(collection.id) ? undefined : collection.id))
            : undefined;
    return {
        // Catalog albums include every track. A playlist still uses its
        // library id, and an unavailable catalog album can use its library copy.
        pathname: "/collection/[kind]/[id]",
        params: {
            kind: collection.resourceKind,
            id: catalogAlbumId ?? libraryId ?? collection.id,
            fallbackId:
                catalogAlbumId && libraryId !== catalogAlbumId
                    ? libraryId
                    : undefined,
            title: collection.title,
            artistName: collection.artistName,
            artworkColor: collection.artworkColor,
            // The small one on purpose: this is what the tint is averaged
            // from, and averaging a 1200px cover downloads 1200px of cover.
            artworkUrl: collection.artworkUrl ?? collection.artworkUrlLarge,
            // The large one is the hero, which is the other thing the screen
            // draws before its own fetch lands.
            artworkUrlLarge: collection.artworkUrlLarge,
        },
    };
}

/**
 * The same screen for an album we only know through a song on it, with that
 * song highlighted. A song's artwork is the album cover, so its color is the
 * album's color. `albumId` defaults to the track's own, which for a library
 * song is the library album; `useAlbumRouteForTrack` finds the full one, and
 * the library album is kept as the fallback.
 */
export function albumRouteForTrack(
    track: MusicItem,
    albumId = track.albumID,
): CollectionRoute | null {
    if (!albumId) return null;
    return {
        pathname: "/collection/[kind]/[id]",
        params: {
            kind: "album",
            id: albumId,
            title: track.albumName ?? "Album",
            artistName: track.artistName,
            artworkColor: track.artworkColor,
            artworkUrl: track.artworkUrl ?? track.artworkUrlLarge,
            artworkUrlLarge: track.artworkUrlLarge,
            highlight: track.catalogId ?? track.id,
            // the library copy, for when the full album will not load
            fallbackId: albumId !== track.albumID ? track.albumID : undefined,
        },
    };
}

type ArtistRoute = {
    pathname: "/artist/[id]";
    params: { id: string; name: string };
};

/**
 * The artist screen, or null for an artist with no catalog id. The screen
 * reads the catalog, so a library-only artist has nowhere to go.
 */
export function artistRoute(artist: ArtistItem): ArtistRoute | null {
    if (!artist.catalogId) return null;
    return {
        pathname: "/artist/[id]",
        params: { id: artist.catalogId, name: artist.name },
    };
}

/** Library ids carry a type prefix (`l.`, `i.`, `p.`), catalog ids are bare. */
export function isLibraryId(id: string) {
    return id.includes(".");
}
