import { useRef, useEffect } from "react";

export function useLatestRef<T>(value: T) {
    const ref = useRef(value);
    useEffect(() => { ref.current = value; });
    return ref;
}
