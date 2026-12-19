import { lazyPreload } from "@/lib/lazy-preload";

/**
 * The recharts-backed charts, the heaviest code on the canvas. They stay out of
 * its chunk so they do not hold up the first paint, but are fetched as soon as
 * it runs, alongside the document, rather than once a measurement is shown.
 */
export const MultiLineChart = lazyPreload(() => import("./Chart"));
export const RegressionChart = lazyPreload(() => import("./RegressionChart"));

void MultiLineChart.preload();
void RegressionChart.preload();
