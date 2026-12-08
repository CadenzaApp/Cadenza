/** Splits the 15 newest distinct songs into standalones and repeated albums. */
export function groupRecentSongs<Song extends { albumId?: string }>(
    newestSongs: readonly Song[],
) {
    const candidates = newestSongs.slice(0, 15);
    const byAlbum = new Map<string, Song[]>();
    for (const song of candidates) {
        if (!song.albumId) continue;
        const songs = byAlbum.get(song.albumId);
        if (songs) songs.push(song);
        else byAlbum.set(song.albumId, [song]);
    }
    const albums = new Map<string, Song>();
    for (const [id, songs] of byAlbum) {
        if (songs.length > 1) albums.set(id, songs[0]);
    }
    return {
        albums,
        songs: candidates.filter(
            ({ albumId }) => !albumId || !albums.has(albumId),
        ),
    };
}

export function selectRecentListening<
    Song,
    Collection extends { playedAt: number },
>(
    songs: readonly Song[],
    collections: readonly Collection[],
): (Song | Collection)[] {
    const leadSongCount = 4;
    const lists = [...collections]
        .sort((a, b) => b.playedAt - a.playedAt)
        .slice(0, 4);
    return [
        ...songs.slice(0, leadSongCount),
        ...lists,
        ...songs.slice(leadSongCount, 10 - lists.length),
    ];
}
