import type { MusicItem } from "@apple-musickit";
import type { Href } from "expo-router";
import { useFocusEffect } from "expo-router/react-navigation";
import { useCallback, useMemo, useState } from "react";

import { dimensionByName } from "@/features/analytics/dimensions";
import { albumRouteForTrack, collectionRoute } from "@/lib/music-routes";
import {
    indexTracksById,
    useCollectionsInfo,
    useTracksForSongIds,
} from "@/lib/musickit-hooks";
import { trackIdentityKeys, uniqueBy } from "@/lib/paged-tracks";
import { decodeQuerySource, querySourceKey } from "@/lib/play-source";
import { albumArtistAndYear } from "@/lib/release-date";
import { useRecentSongPlays, useSourcePlayback } from "@/lib/routes/analytics";
import {
    savedQueryResultsHref,
    savedQuerySourceKey,
    useSavedQueries,
} from "@/lib/routes/saved-queries";
import {
    groupRecentSongs,
    selectRecentListening,
} from "./recent-listening-selection";

const SOURCE_LIMIT = 5;

export type RecentListeningItem = { playedAt: number } & (
    | { kind: "song"; track: MusicItem; albumId?: string }
    | {
          kind: "playlist" | "shared_playlist" | "query" | "album";
          key: string;
          title: string;
          artworkUrl?: string;
          subtitle?: string;
          href: Href;
          collectionId?: string;
          isFavorite?: boolean;
      }
);

export function useRecentListening() {
    const sourcesRead = useSourcePlayback();
    const songsRead = useRecentSongPlays();
    const { savedQueries } = useSavedQueries();
    const [now, setNow] = useState(Date.now);
    useFocusEffect(
        useCallback(() => {
            const refresh = () => setNow(Date.now());
            refresh();
            const timer = setInterval(refresh, 60_000);
            return () => clearInterval(timer);
        }, []),
    );

    const sources = useMemo(() => {
        const savedBySource = new Map(
            (savedQueries ?? []).flatMap((saved) => [
                [savedQuerySourceKey(saved), saved] as const,
                [savedQuerySourceKey(saved, true), saved] as const,
            ]),
        );
        const recent = (sourcesRead.data ?? [])
            .map((play) => ({ play, timestamp: Date.parse(play.played_at) }))
            .filter(({ timestamp }) => Number.isFinite(timestamp))
            .sort((a, b) => b.timestamp - a.timestamp);
        const openable = recent.flatMap(({ play, timestamp }) => {
            if (play.kind === "artist" || play.kind === "album") return [];
            const query =
                play.kind === "query" ? decodeQuerySource(play.id) : null;
            const queryKey = query
                ? querySourceKey(query, play.name ?? undefined)
                : null;
            const saved = queryKey ? savedBySource.get(queryKey) : undefined;
            const key = `${play.kind}:${saved ? savedQuerySourceKey(saved) : (queryKey ?? play.id)}`;
            const href = dimensionByName(play.kind)?.hrefFor?.({
                key,
                entity_id: play.id,
                label: play.name ?? null,
                sub_label: null,
            });
            return href
                ? [
                      {
                          play,
                          kind: play.kind,
                          key,
                          saved,
                          href,
                          playedAt: timestamp,
                      },
                  ]
                : [];
        });
        return uniqueBy(openable, (source) => source.key).slice(
            0,
            SOURCE_LIMIT,
        );
    }, [savedQueries, sourcesRead.data]);

    const songIds = useMemo(
        () => songsRead.data?.map((play) => play.song_id) ?? [],
        [songsRead.data],
    );
    const sampleIds = useMemo(
        () =>
            sources.flatMap(({ play }) =>
                play.sample_song_id ? [play.sample_song_id] : [],
            ),
        [sources],
    );
    const playlistIds = useMemo(
        () =>
            sources.flatMap(({ play }) =>
                play.kind === "playlist" ? [play.id] : [],
            ),
        [sources],
    );
    const lookupIds = useMemo(
        () => [...new Set([...songIds, ...sampleIds])],
        [songIds, sampleIds],
    );
    const { tracks, tracksLoading, tracksErr } = useTracksForSongIds(lookupIds);
    const { collections } = useCollectionsInfo("playlist", playlistIds);
    const tracksById = useMemo(() => indexTracksById(tracks), [tracks]);
    const recentSongs = useMemo(() => {
        const recentTracks = (songsRead.data ?? []).flatMap((play) => {
            const track = tracksById.get(play.song_id);
            const playedAt = Date.parse(play.played_at);
            return track && Number.isFinite(playedAt)
                ? [
                      {
                          kind: "song" as const,
                          track,
                          playedAt,
                          albumId: play.album_id ?? track.albumID,
                      },
                  ]
                : [];
        });
        return groupRecentSongs(
            uniqueBy(recentTracks, ({ track }) => trackIdentityKeys(track)),
        );
    }, [songsRead.data, tracksById]);
    const albumIds = useMemo(
        () => [...recentSongs.albums.keys()],
        [recentSongs],
    );
    const { collections: albums } = useCollectionsInfo("album", albumIds);
    const items = useMemo<RecentListeningItem[]>(() => {
        const playlistsById = indexTracksById(collections);
        const albumsById = indexTracksById(albums);
        const lists: Exclude<RecentListeningItem, { kind: "song" }>[] =
            sources.map(({ play, kind, key, saved, href, playedAt }) => {
                const playlist =
                    play.kind === "playlist"
                        ? playlistsById.get(play.id)
                        : undefined;
                const sample = play.sample_song_id
                    ? tracksById.get(play.sample_song_id)
                    : undefined;
                return {
                    kind,
                    playedAt,
                    key,
                    collectionId:
                        kind === "playlist"
                            ? (playlist?.libraryId ?? play.id)
                            : undefined,
                    isFavorite: saved?.favorite,
                    title:
                        playlist?.title ??
                        saved?.name ??
                        play.name ??
                        (kind === "query" ? "Query" : "Playlist"),
                    artworkUrl:
                        playlist?.artworkUrl ??
                        saved?.artwork_urls[0] ??
                        sample?.artworkUrl,
                    href: playlist
                        ? collectionRoute(playlist)
                        : saved
                          ? savedQueryResultsHref(saved)
                          : href,
                };
            });
        for (const [id, { track, playedAt }] of recentSongs.albums) {
            const album = albumsById.get(id);
            const href = album
                ? collectionRoute(album)
                : albumRouteForTrack(track, id);
            if (!href) continue;
            lists.push({
                kind: "album",
                key: `album:${id}`,
                collectionId: album?.catalogId ?? id,
                playedAt,
                title: album?.title ?? track.albumName ?? "Album",
                subtitle: albumArtistAndYear(
                    album?.artistName ?? track.artistName,
                    album?.releaseDate ?? track.releaseDate,
                ),
                artworkUrl:
                    album?.artworkUrl ??
                    track.artworkUrl ??
                    track.artworkUrlLarge,
                href,
            });
        }
        return selectRecentListening(recentSongs.songs, lists);
    }, [albums, collections, recentSongs, sources, tracksById]);

    return {
        items,
        now,
        isLoading:
            sourcesRead.isLoading || songsRead.isLoading || tracksLoading,
        error: sourcesRead.error ?? songsRead.error ?? tracksErr,
    };
}
