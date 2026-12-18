import "@cap.js/widget";

// React 19 with the react-jsx transform sources intrinsic elements from the
// `react` module's JSX namespace, not the global one — augment there.
declare module "react" {
    namespace JSX {
        interface IntrinsicElements {
            "cap-widget": DetailedHTMLProps<
                HTMLAttributes<HTMLElement>,
                HTMLElement
            > & {
                "data-cap-api-endpoint"?: string;
                onsolve?: (e: CustomEvent<{ token: string }>) => void;
                onprogress?: (e: CustomEvent<{ progress: number }>) => void;
                onerror?: (e: CustomEvent<{ message: string }>) => void;
            };
        }
    }
}

interface CapWidgetProps {
    siteKey: string;
    onSolve: (token: string) => void;
    onError?: (error: string) => void;
}

export function CapWidget({ siteKey, onSolve, onError }: CapWidgetProps) {
    if (!siteKey) return null;

    return (
        <cap-widget
            data-cap-api-endpoint={`/cap/${siteKey}/`}
            onsolve={(e) => onSolve(e.detail.token)}
            onerror={onError ? (e) => onError(e.detail.message) : undefined}
        />
    );
}
