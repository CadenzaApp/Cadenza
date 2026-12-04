import assert from "node:assert/strict";
import test from "node:test";

import { fullKeyboardHeight, keyboardOverlap } from "./keyboard-overlap.ts";

test("a sheet that stays in place clears the whole keyboard", () => {
    assert.equal(keyboardOverlap(340, 720, 720), 340);
});

test("native resizing is not counted twice", () => {
    assert.equal(keyboardOverlap(340, 720, 380), 0);
    assert.equal(keyboardOverlap(340, 720, 520), 140);
});

test("a taller sheet and a hidden keyboard never produce negative padding", () => {
    assert.equal(keyboardOverlap(340, 720, 750), 340);
    assert.equal(keyboardOverlap(0, 720, 380), 0);
});

test("Android adds back the navigation bar React Native leaves out", () => {
    assert.equal(
        fullKeyboardHeight("android", { height: 300, screenY: 552 }, 900, 48),
        348,
    );
});

test("iOS takes the keyboard's height, capped at what lies below its top", () => {
    assert.equal(
        fullKeyboardHeight("ios", { height: 336, screenY: 508 }, 844, 34),
        336,
    );
    assert.equal(
        fullKeyboardHeight("ios", { height: 336, screenY: 600 }, 844, 34),
        244,
    );
});

test("a hidden keyboard has no height on either platform", () => {
    assert.equal(
        fullKeyboardHeight("android", { height: 0, screenY: 900 }, 900, 48),
        0,
    );
    assert.equal(
        fullKeyboardHeight("ios", { height: 0, screenY: 844 }, 844, 34),
        0,
    );
});
