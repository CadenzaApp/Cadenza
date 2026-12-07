import assert from "node:assert/strict";
import test from "node:test";

import {
    groupRecentSongs,
    selectRecentListening,
} from "./recent-listening-selection.ts";

test("groups multiple songs from an album within the newest 15 only", () => {
    const newest = { id: 1, albumId: "repeat" };
    const standalone = { id: 2, albumId: "outside-window" };
    const middle = Array.from({ length: 12 }, (_, index) => ({
        id: index + 3,
        albumId: undefined,
    }));
    const { albums, songs } = groupRecentSongs([
        newest,
        standalone,
        ...middle,
        { id: 15, albumId: "repeat" },
        { id: 16, albumId: "outside-window" },
    ]);

    assert.deepEqual([...albums], [["repeat", newest]]);
    assert.deepEqual(songs, [standalone, ...middle]);
});

test("leads with four songs, sorts four collections by time and fills to ten", () => {
    const songs = Array.from({ length: 12 }, (_, index) => ({ id: index + 1 }));
    const collections = [2, 5, 1, 4, 3].map((playedAt) => ({
        id: 20 + playedAt,
        playedAt,
    }));
    assert.deepEqual(
        selectRecentListening(songs, collections).map(({ id }) => id),
        [1, 2, 3, 4, 25, 24, 23, 22, 5, 6],
    );
    assert.deepEqual(
        selectRecentListening(songs.slice(0, 1), collections.slice(0, 1)),
        [songs[0], collections[0]],
    );
});
