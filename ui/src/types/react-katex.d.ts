declare module "react-katex" {
    import type { FC } from "react";

    interface MathComponentProps {
        math?: string;
        children?: string;
        errorColor?: string;
        renderError?: (error: Error) => React.ReactNode;
        settings?: Record<string, unknown>;
        as?: string | React.ComponentType<unknown>;
    }

    export const InlineMath: FC<MathComponentProps>;
    export const BlockMath: FC<MathComponentProps>;
}
