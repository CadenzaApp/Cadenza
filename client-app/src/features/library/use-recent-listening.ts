import type { MusicItem } from "@apple-musickit";
import type { Href } from "expo-router";
import { useFocusEffect } from "expo-router/react-navigation";
import { useCallback, useMemo, useState } from "react";

import { dimensionByName } from "@/features/analytics/dimensions";
import { collectionRoute } from "@/lib/music-routes";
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

const SOURCE_LIMIT = 4;
const SOURCE_WINDOW_MS = 10 * 24 * 60 * 60 * 1000;

export type RecentListeningItem = { playedAt: number } & (
    | { kind: "song"; track: MusicItem }
    | {
          kind: "playlist" | "shared_playlist" | "query" | "album";
          key: string;
          title: string;
          artworkUrl?: string;
          subtitle?: string;
          href: Href;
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
        const cutoff = now - SOURCE_WINDOW_MS;
        const recent = (sourcesRead.data ?? [])
            .map((play) => ({ play, timestamp: Date.parse(play.played_at) }))
            .filter(
                ({ play, timestamp }) =>
                    play.kind !== "artist" && timestamp >= cutoff,
            )
            .sort((a, b) => b.timestamp - a.timestamp);
        const openable = recent.flatMap(({ play }) => {
            if (play.kind === "artist") return [];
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
            return href ? [{ play, kind: play.kind, key, saved, href }] : [];
        });
        return uniqueBy(openable, (source) => source.key).slice(
            0,
            SOURCE_LIMIT,
        );
    }, [now, savedQueries, sourcesRead.data]);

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
    const albumIds = useMemo(
        () =>
            sources.flatMap(({ play }) =>
                play.kind === "album" ? [play.id] : [],
            ),
        [sources],
    );
    const { collections: albums } = useCollectionsInfo("album", albumIds);
    const items = useMemo<RecentListeningItem[]>(() => {
        const tracksById = indexTracksById(tracks);
        const playlistsById = indexTracksById(collections);
        const albumsById = indexTracksById(albums);
        const songCount = sources.length < SOURCE_LIMIT ? 5 : 3;
        const recentTracks = (songsRead.data ?? []).flatMap((play) => {
            const track = tracksById.get(play.song_id);
            return track
                ? [
                      {
                          kind: "song" as const,
                          track,
                          playedAt: Date.parse(play.played_at),
                      },
                  ]
                : [];
        });
        const songs = uniqueBy(recentTracks, ({ track }) =>
            trackIdentityKeys(track),
        );
        const lists = sources.map(({ play, kind, key, saved, href }) => {
            const album =
                kind === "album" ? albumsById.get(play.id) : undefined;
            const playlist =
                play.kind === "playlist"
                    ? playlistsById.get(play.id)
                    : undefined;
            const collection = album ?? playlist;
            const sample = play.sample_song_id
                ? tracksById.get(play.sample_song_id)
                : undefined;
            return {
                kind,
                playedAt: Date.parse(play.played_at),
                key,
                title:
                    album?.title ??
                    playlist?.title ??
                    saved?.name ??
                    play.name ??
                    (kind === "album"
                        ? (sample?.albumName ?? "Album")
                        : kind === "query"
                          ? "Query"
                          : "Playlist"),
                subtitle:
                    kind === "album"
                        ? albumArtistAndYear(
                              album?.artistName ?? sample?.artistName,
                              album?.releaseDate ?? sample?.releaseDate,
                          )
                        : undefined,
                artworkUrl:
                    album?.artworkUrl ??
                    playlist?.artworkUrl ??
                    saved?.artwork_urls[0] ??
                    sample?.artworkUrl,
                href: collection
                    ? collectionRoute(collection)
                    : saved
                      ? savedQueryResultsHref(saved)
                      : href,
            };
        });
        return [
            ...songs.slice(0, songCount),
            ...lists,
            ...songs.slice(songCount, 10 - lists.length),
        ];
    }, [albums, collections, songsRead.data, sources, tracks]);

    return {
        items,
        now,
        isLoading:
            sourcesRead.isLoading || songsRead.isLoading || tracksLoading,
        error: sourcesRead.error ?? songsRead.error ?? tracksErr,
    };
}
