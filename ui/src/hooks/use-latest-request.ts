import { useCallback, useEffect, useRef } from "react";

/**
 * Guards against responses that arrive out of order. Call the returned
 * function when a request starts; the check it hands back is true only while
 * that request is the newest one and the component is still mounted.
 */
export function useLatestRequest(): () => () => boolean {
    const latest = useRef(0);
    useEffect(
        () => () => {
            latest.current++;
        },
        [],
    );
    return useCallback(() => {
        const request = ++latest.current;
        return () => request === latest.current;
    }, []);
}
