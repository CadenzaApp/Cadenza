import assert from "node:assert/strict";
import test from "node:test";

import { nextPage, pageAtOffset, toPages } from "./paged-carousel-pages.ts";

test("pages keep the order and the last one holds the rest", () => {
    assert.deepEqual(toPages([1, 2, 3, 4, 5, 6, 7, 8, 9], 4), [
        [1, 2, 3, 4],
        [5, 6, 7, 8],
        [9],
    ]);
});

test("pages stop at the cap", () => {
    assert.deepEqual(toPages([1, 2, 3, 4, 5], 2, 2), [
        [1, 2],
        [3, 4],
    ]);
});

test("no items, no pages", () => {
    assert.deepEqual(toPages([], 4), []);
});

test("an offset rounds to the nearest page and stays in range", () => {
    assert.equal(pageAtOffset(0, 400, 3), 0);
    assert.equal(pageAtOffset(390, 400, 3), 1);
    assert.equal(pageAtOffset(5000, 400, 3), 2);
    assert.equal(pageAtOffset(-20, 400, 3), 0);
    assert.equal(pageAtOffset(100, 0, 3), 0);
});

test("the page after the last is the first", () => {
    assert.equal(nextPage(0, 3), 1);
    assert.equal(nextPage(2, 3), 0);
    assert.equal(nextPage(0, 1), 0);
    assert.equal(nextPage(0, 0), 0);
});
