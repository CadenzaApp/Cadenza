/**
 * Runs at most a fixed number of async calls at once; the rest wait their
 * turn, first come first served. Import-free so it can be unit tested.
 */
export function limitConcurrency(max: number) {
    let running = 0;
    const waiting: (() => void)[] = [];

    return async function run<T>(call: () => Promise<T>): Promise<T> {
        if (running >= max) {
            await new Promise<void>((resolve) => waiting.push(resolve));
        }
        running += 1;
        try {
            return await call();
        } finally {
            running -= 1;
            waiting.shift()?.();
        }
    };
}
