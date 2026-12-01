import assert from "node:assert/strict";
import test from "node:test";

import type { MusicItem } from "@apple-musickit";

import {
    inLibraryOrder,
    readThroughSaved,
    type SavedSongLookup,
} from "./saved-songs.ts";

function song(id: string, fields: Partial<MusicItem> = {}): MusicItem {
    return {
        id,
        resourceKind: "song",
        source: "catalog",
        title: `Song ${id}`,
        playbackType: "song",
        ...fields,
    } as MusicItem;
}

/** A saved store and an Apple Music in memory, recording what was asked. */
function fakeLookup({
    saved = {},
    apple = [],
    loadFails = false,
    saveFails = false,
}: {
    saved?: Record<string, MusicItem>;
    apple?: MusicItem[];
    loadFails?: boolean;
    saveFails?: boolean;
} = {}) {
    const rows = new Map(Object.entries(saved));
    const calls = {
        fetched: [] as string[][],
        saved: [] as string[],
        errors: 0,
    };
    const appleById = new Map<string, MusicItem>();
    for (const item of apple) {
        for (const id of [item.id, item.catalogId, item.libraryId]) {
            if (id) appleById.set(id, item);
        }
    }
    const lookup: SavedSongLookup = {
        async load(ids) {
            if (loadFails) throw new Error("load failed");
            return new Map(
                ids.flatMap((id) => {
                    const row = rows.get(id);
                    return row ? [[id, row] as const] : [];
                }),
            );
        },
        async fetch(ids) {
            calls.fetched.push([...ids]);
            return ids.flatMap((id) => {
                const item = appleById.get(id);
                return item ? [item] : [];
            });
        },
        async save(songs) {
            if (saveFails) throw new Error("save failed");
            for (const { id, song: item } of songs) {
                rows.set(id, item);
                calls.saved.push(id);
            }
        },
        onStoreError: () => {
            calls.errors += 1;
        },
    };
    return { lookup, rows, calls };
}

test("saved songs are answered without asking Apple", async () => {
    const { lookup, calls } = fakeLookup({ saved: { a: song("a") } });
    const found = await readThroughSaved(["a"], lookup);
    assert.deepEqual(
        found.map((item) => item.id),
        ["a"],
    );
    assert.deepEqual(calls.fetched, []);
});

test("only the songs not saved are asked of Apple, and then saved", async () => {
    const { lookup, calls, rows } = fakeLookup({
        saved: { a: song("a") },
        apple: [song("b"), song("c")],
    });
    const found = await readThroughSaved(["a", "b", "c"], lookup);
    assert.deepEqual(
        found.map((item) => item.id),
        ["a", "b", "c"],
    );
    assert.deepEqual(calls.fetched, [["b", "c"]]);
    assert.deepEqual([...rows.keys()].sort(), ["a", "b", "c"]);
});

test("a song is saved under the id it was asked for by", async () => {
    // asked for by library id, answered as the catalog song
    const { lookup, rows } = fakeLookup({
        apple: [song("1", { libraryId: "i.x", catalogId: "1" })],
    });
    await readThroughSaved(["i.x"], lookup);
    assert.deepEqual([...rows.keys()], ["i.x"]);
});

test("a song Apple does not know is neither returned nor saved", async () => {
    const { lookup, calls } = fakeLookup({ apple: [] });
    const found = await readThroughSaved(["gone"], lookup);
    assert.deepEqual(found, []);
    assert.deepEqual(calls.saved, []);
});

test("keeps the order asked for and returns a song asked for twice once", async () => {
    const both = song("1", { libraryId: "i.1", catalogId: "1" });
    const { lookup } = fakeLookup({ saved: { b: song("b") }, apple: [both] });
    const found = await readThroughSaved(["i.1", "b", "1"], lookup);
    assert.deepEqual(
        found.map((item) => item.id),
        ["1", "b"],
    );
});

test("a store that fails to load asks Apple for everything", async () => {
    const { lookup, calls } = fakeLookup({
        saved: { a: song("a") },
        apple: [song("a")],
        loadFails: true,
    });
    const found = await readThroughSaved(["a"], lookup);
    assert.equal(found.length, 1);
    assert.deepEqual(calls.fetched, [["a"]]);
    assert.equal(calls.errors, 1);
});

test("a store that fails to save still returns what Apple found", async () => {
    const { lookup, calls } = fakeLookup({
        apple: [song("a")],
        saveFails: true,
    });
    const found = await readThroughSaved(["a"], lookup);
    assert.equal(found.length, 1);
    assert.equal(calls.errors, 1);
});

test("a lookup Apple fails is not swallowed", async () => {
    const { lookup } = fakeLookup();
    lookup.fetch = async () => {
        throw new Error("429");
    };
    await assert.rejects(readThroughSaved(["a"], lookup), /429/);
});

test("library order is by title when no sort is given, ignoring case", () => {
    const songs = [song("1", { title: "beta" }), song("2", { title: "Alpha" })];
    assert.deepEqual(
        inLibraryOrder(songs).map((item) => item.title),
        ["Alpha", "beta"],
    );
});

test("newest additions first, and songs without a date last", () => {
    const songs = [
        song("old", { title: "Old", libraryAddedDate: 100 }),
        song("none", { title: "Undated" }),
        song("new", { title: "New", libraryAddedDate: 300 }),
    ];
    const order = inLibraryOrder(songs, {
        option: "dateAdded",
        direction: "descending",
    }).map((item) => item.id);
    assert.deepEqual(order, ["new", "old", "none"]);
});

test("library order leaves the songs it was given alone", () => {
    const songs = [song("b", { title: "B" }), song("a", { title: "A" })];
    inLibraryOrder(songs);
    assert.deepEqual(
        songs.map((item) => item.id),
        ["b", "a"],
    );
});
