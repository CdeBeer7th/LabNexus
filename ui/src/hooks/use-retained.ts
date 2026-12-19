import { useState } from "react";

/**
 * The last non-null value, so a dialog or drawer keeps its content while it
 * animates out instead of going blank the moment its target is cleared.
 */
export function useRetained<T>(value: T | null): T | null {
    const [last, setLast] = useState(value);
    if (value !== null && value !== last) setLast(value);
    return value ?? last;
}
