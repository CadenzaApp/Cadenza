/** The space a bottom-aligned sheet still needs after any native resize. */
export function keyboardOverlap(
    keyboardHeight: number,
    restingHeight: number,
    bodyHeight: number,
): number {
    const resizedBy = Math.max(0, restingHeight - bodyHeight);
    return Math.max(0, keyboardHeight - resizedBy);
}

/**
 * The keyboard's height over a sheet that reaches the bottom of the screen,
 * from a keyboard event or `Keyboard.metrics()`.
 *
 * iOS reports the whole keyboard; it is capped at what lies below the
 * keyboard's top edge. Android reports it less the navigation bar
 * (`imeInsets.bottom - barInsets.bottom` in React Native's `ReactRootView`),
 * but an edge to edge sheet runs behind that bar, so the bar's inset is added
 * back. Without it the composer sat one navigation bar too low.
 */
export function fullKeyboardHeight(
    platform: string,
    keyboard: { height: number; screenY: number },
    screenHeight: number,
    bottomInset: number,
): number {
    if (keyboard.height <= 0) return 0;
    if (platform === "android") return keyboard.height + bottomInset;
    return Math.max(
        0,
        Math.min(keyboard.height, screenHeight - keyboard.screenY),
    );
}
