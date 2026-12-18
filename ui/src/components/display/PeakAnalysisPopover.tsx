// The combined "peak analysis" popover was split into three focused popovers —
// Convert, Integrate and Differentiate — under ./analysis. This module stays as
// the import path the rest of the app already uses and simply re-exports them,
// so the split did not require touching every consumer.

export { ConvertPopover } from "./analysis/ConvertPopover";
export { IntegratePopover } from "./analysis/IntegratePopover";
export { DifferentiatePopover } from "./analysis/DifferentiatePopover";
export type {
    AnalysisMeasurementData,
    AnalysisParameterResult,
    DeriveSeriesResult,
    PeakAnalysisApplyResult,
} from "./analysis/types";
