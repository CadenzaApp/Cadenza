import type { MusicItem } from "@apple-musickit";
import assert from "node:assert/strict";
import test from "node:test";

import { collectionRoute } from "./music-routes.ts";

const libraryAlbum: MusicItem = {
    id: "l.album",
    libraryId: "l.album",
    catalogId: "123",
    resourceKind: "album",
    playbackType: "album" as MusicItem["playbackType"],
    source: "library",
    title: "Album",
};

test("a library album opens the complete catalog album with a library fallback", () => {
    const { id, fallbackId } = collectionRoute(libraryAlbum).params;
    assert.equal(id, "123");
    assert.equal(fallbackId, "l.album");
});

test("a library-only album can still open", () => {
    const { id, fallbackId } = collectionRoute({
        ...libraryAlbum,
        catalogId: undefined,
    }).params;
    assert.equal(id, "l.album");
    assert.equal(fallbackId, undefined);
});

test("a library playlist still opens its library tracks", () => {
    const { id, fallbackId } = collectionRoute({
        ...libraryAlbum,
        resourceKind: "playlist",
        playbackType: "playlist" as MusicItem["playbackType"],
        libraryId: "p.playlist",
    }).params;
    assert.equal(id, "p.playlist");
    assert.equal(fallbackId, undefined);
});
