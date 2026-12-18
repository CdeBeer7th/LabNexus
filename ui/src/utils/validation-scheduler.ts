// src/utils/validation-scheduler.ts
// Decides which validation result the open document shows. Validation is
// debounced and asynchronous (the schema is loaded on first use), so a result
// can arrive after the document it describes was edited, replaced or closed.
// Only the most recent request may publish, and it always does: an empty
// result is what clears the warnings of the state before it.

export interface ValidationScheduler<Doc, Version> {
    /** Validate an edited state of the open document, debounced. */
    schedule(doc: Doc, version: Version): void;
    /** A different document or revision was loaded: clear at once, validate now. */
    load(doc: Doc, version: Version): void;
    /** No document is open: clear, and drop whatever is pending. */
    reset(): void;
    /** Drop whatever is pending without publishing (unmount). */
    cancel(): void;
}

/** React-style setter: receives the previous list and returns the next one. */
type Publish<Issue> = (update: (previous: Issue[]) => Issue[]) => void;

export function createValidationScheduler<Doc, Version, Issue>(options: {
    validate: (doc: Doc, version: Version) => Promise<Issue[]>;
    publish: Publish<Issue>;
    debounceMs: number;
}): ValidationScheduler<Doc, Version> {
    const { validate, publish, debounceMs } = options;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let latest = 0;

    const cancel = () => {
        latest += 1;
        if (timer !== null) clearTimeout(timer);
        timer = null;
    };

    const run = (doc: Doc, version: Version) => {
        const request = latest;
        validate(doc, version)
            .then((issues) => {
                if (request !== latest) return;
                // Keep the list's identity when nothing changed: a new one
                // reopens a warnings drawer the user has dismissed.
                publish((previous) =>
                    JSON.stringify(previous) === JSON.stringify(issues) ? previous : issues,
                );
            })
            .catch(() => {
                /* validation is advisory */
            });
    };

    const reset = () => {
        cancel();
        // Deliberately a new list even if already empty; see `run`.
        publish(() => []);
    };

    return {
        schedule(doc, version) {
            cancel();
            timer = setTimeout(() => {
                timer = null;
                run(doc, version);
            }, debounceMs);
        },
        load(doc, version) {
            reset();
            run(doc, version);
        },
        reset,
        cancel,
    };
}
