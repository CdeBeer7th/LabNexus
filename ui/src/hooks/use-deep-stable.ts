import { useState } from "react";
import { deepEqual } from "@/utils/deep-equal";

/**
 * Returns a referentially stable version of `value`: when the incoming `value`
 * is deep-equal to the one returned on the previous render, the previously
 * retained reference is returned instead of the new one.
 *
 * This lets a downstream `React.memo` child skip a re-render when an upstream
 * reference changed but the underlying content did not — e.g. a collaborator
 * WebSocket update replaces the whole EnzymeML document object (so every
 * derived slice gets a fresh reference), yet the slice this component feeds to
 * a chart is byte-for-byte unchanged. Without this, the chart re-renders its
 * full recharts subtree on every unrelated peer edit.
 *
 * Implemented with React's documented "store information from previous renders"
 * pattern (setState during render): when the content genuinely changes, the
 * retained value is swapped and React re-runs this component before committing,
 * so no wasted commit and no ref-mutation-during-render. The cost is one
 * `deepEqual` pass per render of the caller in exchange for skipping the (far
 * heavier) chart redraw — only worth it for values that both churn by reference
 * and feed an expensive memoised subtree.
 */
export function useDeepStable<T>(value: T): T {
    const [stable, setStable] = useState(value);
    if (!deepEqual(stable, value)) {
        setStable(value);
        return value;
    }
    return stable;
}
