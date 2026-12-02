/**
 * Splits `items` into pages of `size`, keeping their order. At most
 * `maxPages` come back; what is past them is left off.
 */
export function toPages<T>(
    items: readonly T[],
    size: number,
    maxPages = Number.POSITIVE_INFINITY,
): T[][] {
    const pages: T[][] = [];
    for (
        let start = 0;
        start < items.length && pages.length < maxPages;
        start += size
    ) {
        pages.push(items.slice(start, start + size));
    }
    return pages;
}

/** The page a scroll offset rests on, within `0 .. count - 1`. */
export function pageAtOffset(
    offset: number,
    width: number,
    count: number,
): number {
    if (count <= 0 || width <= 0) return 0;
    const page = Math.round(offset / width);
    return Math.min(Math.max(page, 0), count - 1);
}

/** The page after `page`, back to the first after the last. */
export function nextPage(page: number, count: number): number {
    if (count <= 1) return 0;
    return (page + 1) % count;
}
