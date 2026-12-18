import * as React from "react";
import { useTheme } from "@/hooks/use-theme";
import { isDarkTheme } from "@/contexts/theme-context";
import type { BgVariant } from "@/contexts/BiochemBgContext";
import { getScrollParent } from "@/lib/scroll";

// Each canvas below is **one viewport tall** and `position: sticky` at the top
// of a full-height, out-of-flow wrapper. So it tracks the visible area at any
// scroll position and *appears* to span the entire scrollable height, while its
// pixel buffer never exceeds a single viewport.
//
// This is the key performance property. An earlier design sized the canvas to
// the full *content* height, so a long page allocated a huge backing store that
// had to be cleared, repainted and re-uploaded every frame — and had to freeze
// during scroll (via a since-removed `pauseWhileScrolling` helper) to stop the
// compositor re-rastering that page-tall layer. A viewport-bounded canvas is
// cheap to repaint continuously, so the loop now runs during scroll too — which
// is what lets the DNA helix turn in response to scrolling (see
// `trackScrollOffset` + `DnaHelixBg`). Loops still pause while the tab is hidden
// and never start under `prefers-reduced-motion`.
//
// Sticky (not a JS-driven `translateY`) is what keeps it steady. A previous
// version re-applied `transform: translateY(scrollOffset)` from a scroll
// listener: scroll offsets are committed by the compositor *before* JS runs, so
// the canvas was always positioned for the *previous* scroll position and
// visibly slid against the content on every wheel tick — worst during momentum
// scrolling, where the offset can jump hundreds of pixels between frames.
// Sticky is resolved by the compositor in the same frame as the scroll itself,
// so it cannot lag by construction. The wrapper in the layouts that mount this
// must therefore NOT be `overflow: hidden` — that would make it the sticky
// element's own (never-scrolling) scrollport and silently disable the pinning.
//
// Because the canvas is viewport-sized, the ResizeObserver below only fires on
// real viewport/width changes (not content growth or accordion toggles), cutting
// resize churn while keeping the bitmap glued to its CSS box.

// ── theme helpers ──────────────────────────────────────────────────────────────

function useIsDark(): boolean {
    const { theme } = useTheme();
    const [isDark, setIsDark] = React.useState(() => {
        if (isDarkTheme(theme)) return true;
        if (theme === "light") return false;
        return window.matchMedia("(prefers-color-scheme: dark)").matches;
    });

    React.useEffect(() => {
        const update = () => {
            if (isDarkTheme(theme)) setIsDark(true);
            else if (theme === "light") setIsDark(false);
            else setIsDark(window.matchMedia("(prefers-color-scheme: dark)").matches);
        };
        update();
        const mq = window.matchMedia("(prefers-color-scheme: dark)");
        mq.addEventListener("change", update);
        return () => mq.removeEventListener("change", update);
    }, [theme]);

    return isDark;
}

// ── Scroll offset tracker ──────────────────────────────────────────────────────

// Tracks the scroll offset of the canvas's own scroll container, so a
// scroll-driven animation works in both places BiochemBg is mounted: the window
// (landing pages) and the dashboard's inner Radix ScrollArea viewport. The
// listener does nothing but cache a number — no DOM writes, no rAF scheduling —
// so it stays off the critical path of the scroll itself; the animation loop
// polls the allocation-free `get()` once per frame. Only DnaHelixBg needs this;
// canvas *positioning* is CSS sticky (see VIEWPORT_CANVAS_STYLE).
function trackScrollOffset(el: HTMLElement): {
    get: () => number;
    cleanup: () => void;
} {
    const scroller = getScrollParent(el);
    const isWindow = scroller === window;
    const read = () =>
        isWindow ? window.scrollY || 0 : (scroller as HTMLElement).scrollTop;
    let offset = read();
    const onScroll = () => {
        offset = read();
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return {
        get: () => offset,
        cleanup: () => scroller.removeEventListener("scroll", onScroll),
    };
}

// Shared canvas style: one viewport tall, stuck to the top of the (page-tall)
// wrapper, so its backing store stays bounded to one viewport however long the
// page is. `100vh` (not `dvh`) is deliberate — it doesn't change as mobile
// browser chrome shows/hides, so it won't fire a resize+re-raster on every
// scroll. `display: block` avoids the inline-baseline gap a bare <canvas> would
// otherwise add under the sticky box.
//
// `maxHeight: 100%` does the clipping the wrapper's `overflow: hidden` used to,
// without the wrapper having to clip (which would break sticky — see the
// wrapper's comment). It only ever bites when the wrapper is shorter than the
// viewport; otherwise a 100vh canvas would hang past the bottom of the content
// and, since scrollable overflow is measured across descendants, add its own
// dead scroll distance to the page.
const VIEWPORT_CANVAS_STYLE: React.CSSProperties = {
    position: "sticky",
    top: 0,
    display: "block",
    width: "100%",
    height: "100vh",
    maxHeight: "100%",
    pointerEvents: "none",
};

// ── Molecule field ─────────────────────────────────────────────────────────────

interface MoleculeFieldBgProps {
    density?: number;
    reactive?: boolean;
    accent: string;
    atomColor: string;
    bondColor: string;
}

function MoleculeFieldBg({
    density = 55,
    reactive = true,
    accent,
    atomColor,
    bondColor,
}: MoleculeFieldBgProps) {
    const canvasRef = React.useRef<HTMLCanvasElement>(null);

    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d")!;
        let w = 0, h = 0;
        let atoms: { x: number; y: number; vx: number; vy: number; r: number; hue: string }[] = [];
        // Store raw viewport coords here and resolve them against the canvas
        // rect at most once per frame inside `tick` — see `onMove`.
        const mouse = { clientX: -9999, clientY: -9999, active: false };

        // Returns true only when the pixel dimensions actually changed, so
        // no-op ResizeObserver callbacks (fired e.g. when an accordion toggles
        // but the background box is unchanged) don't reset the raster.
        const resize = (): boolean => {
            // Cap at 2: above that the backing store grows quadratically
            // (a 3x display quadruples the pixels to clear+repaint every frame)
            // for no visible gain on a soft, blurry decorative background.
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const nextW = canvas.clientWidth;
            const nextH = canvas.clientHeight;
            if (nextW === w && nextH === h) return false;
            w = nextW;
            h = nextH;
            canvas.width = w * dpr;
            canvas.height = h * dpr;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            return true;
        };

        const spawn = () => {
            atoms = Array.from({ length: density }, () => ({
                x: Math.random() * w,
                y: Math.random() * h,
                vx: (Math.random() - 0.5) * 0.25,
                vy: (Math.random() - 0.5) * 0.25,
                r: Math.random() * 2 + 1.5,
                hue: Math.random() < 0.15 ? accent : atomColor,
            }));
        };

        let raf = 0;
        let running = false;

        // Pure repaint of the current atom positions — no physics step, no
        // rAF scheduling. Kept separate from `tick` so `onResize` can call it
        // synchronously right after reallocating the canvas: setting
        // canvas.width/height clears the bitmap immediately, and if nothing
        // repaints it until the *next* independently-scheduled rAF tick, the
        // background visibly blanks out for a frame (or more, if the main
        // thread is busy with the foreground animation that triggered the
        // resize in the first place).
        //
        // Bonds are drawn in a handful of fixed opacity buckets rather than one
        // `beginPath`/`strokeStyle`/`stroke` triple per pair. A continuous alpha
        // meant every one of the O(n²) close pairs (up to ~1500 at the default
        // density) was its own state change plus its own draw call, every frame
        // — by far the dominant cost of this background, and the one that made
        // it stutter on a busy main thread. Quantising the fade into
        // BOND_ALPHA_STEPS levels lets all bonds at the same opacity accumulate
        // into one Path2D and go out in a single stroke: ~6 draw calls instead
        // of ~1500, visually indistinguishable on a soft blurred field. Atoms
        // are batched the same way — they only ever use two colours.
        const bondRgbaPrefix = bondColor.startsWith("rgb(")
            ? `${bondColor.replace("rgb(", "rgba(").slice(0, -1)},`
            : bondColor;
        const BOND_DIST = 120;
        const BOND_DIST_SQ = BOND_DIST * BOND_DIST;
        const BOND_ALPHA_STEPS = 6;
        // Bucket b covers proximity [b/steps, (b+1)/steps); paint it at the
        // alpha its midpoint would have had under the old continuous ramp.
        const bondStyles = Array.from(
            { length: BOND_ALPHA_STEPS },
            (_, b) => `${bondRgbaPrefix}${(((b + 0.5) / BOND_ALPHA_STEPS) * 0.28).toFixed(3)})`,
        );
        const renderFrame = () => {
            ctx.clearRect(0, 0, w, h);
            ctx.lineWidth = 0.7;

            const bondPaths = Array.from(
                { length: BOND_ALPHA_STEPS },
                () => new Path2D(),
            );
            for (let i = 0; i < atoms.length; i++) {
                const ai = atoms[i];
                for (let j = i + 1; j < atoms.length; j++) {
                    const aj = atoms[j];
                    const dx = ai.x - aj.x;
                    const dy = ai.y - aj.y;
                    const dSq = dx * dx + dy * dy;
                    // Compare squared distances so the sqrt only runs for pairs
                    // that actually get a bond.
                    if (dSq >= BOND_DIST_SQ) continue;
                    const proximity = 1 - Math.sqrt(dSq) / BOND_DIST;
                    const bucket = Math.min(
                        BOND_ALPHA_STEPS - 1,
                        (proximity * BOND_ALPHA_STEPS) | 0,
                    );
                    const path = bondPaths[bucket];
                    path.moveTo(ai.x, ai.y);
                    path.lineTo(aj.x, aj.y);
                }
            }
            for (let b = 0; b < BOND_ALPHA_STEPS; b++) {
                ctx.strokeStyle = bondStyles[b];
                ctx.stroke(bondPaths[b]);
            }

            const accentPath = new Path2D();
            const plainPath = new Path2D();
            for (const a of atoms) {
                const path = a.hue === accent ? accentPath : plainPath;
                path.moveTo(a.x + a.r, a.y); // avoid a connecting line from the previous arc
                path.arc(a.x, a.y, a.r, 0, Math.PI * 2);
            }
            ctx.fillStyle = accent;
            ctx.fill(accentPath);
            ctx.fillStyle = atomColor;
            ctx.fill(plainPath);
        };

        const tick = () => {
            if (!running) return;
            // Resolve the pointer's canvas-relative position once per frame.
            // getBoundingClientRect() forces a synchronous layout flush; doing
            // it here (at most 60×/s, and only while the pointer is active)
            // instead of inside the window `mousemove` handler avoids a reflow
            // on every one of the hundreds of move events fired during any drag
            // anywhere on the page. Reading layout at the top of the rAF frame
            // is safe — the canvas draws below don't invalidate document layout.
            let mouseX = -9999;
            let mouseY = -9999;
            if (reactive && mouse.active) {
                const r = canvas.getBoundingClientRect();
                mouseX = mouse.clientX - r.left;
                mouseY = mouse.clientY - r.top;
            }
            atoms.forEach((a) => {
                if (reactive && mouse.active) {
                    const dx = a.x - mouseX;
                    const dy = a.y - mouseY;
                    const d = Math.sqrt(dx * dx + dy * dy);
                    if (d < 140 && d > 0) {
                        a.vx += (dx / d) * 0.12;
                        a.vy += (dy / d) * 0.12;
                    }
                }
                a.x += a.vx;
                a.y += a.vy;
                a.vx *= 0.98;
                a.vy *= 0.98;
                if (a.x < 0 || a.x > w) a.vx *= -1;
                if (a.y < 0 || a.y > h) a.vy *= -1;
                a.x = Math.max(0, Math.min(w, a.x));
                a.y = Math.max(0, Math.min(h, a.y));
            });
            renderFrame();
            raf = requestAnimationFrame(tick);
        };

        const onMove = (e: MouseEvent) => {
            // Cheap: just record the raw coords. The rect lookup (a layout
            // flush) is deferred to the once-per-frame resolve in `tick`.
            mouse.clientX = e.clientX;
            mouse.clientY = e.clientY;
            mouse.active = true;
        };
        const onLeave = () => { mouse.active = false; };
        // On a real size change, keep the existing atoms and just clamp them
        // into the new bounds — respawning on every resize caused the whole
        // field to visibly reset whenever the layout reflowed.
        const onResize = () => {
            if (!resize()) return;
            atoms.forEach((a) => {
                a.x = Math.max(0, Math.min(w, a.x));
                a.y = Math.max(0, Math.min(h, a.y));
            });
            renderFrame();
        };
        // Honour reduced-motion: paint one static frame and never start the
        // rAF loop. The `running` flag lets `stopLoop` interrupt a loop even
        // between a tick's render and its self-reschedule.
        const reduceMotion = window.matchMedia(
            "(prefers-reduced-motion: reduce)",
        ).matches;
        const startLoop = () => {
            if (reduceMotion || document.hidden || running) return;
            running = true;
            raf = requestAnimationFrame(tick);
        };
        const stopLoop = () => {
            running = false;
            cancelAnimationFrame(raf);
        };
        const onVisibility = () => {
            if (document.hidden) stopLoop();
            else startLoop();
        };

        resize();
        spawn();
        if (reduceMotion) {
            renderFrame();
        } else {
            // The canvas is viewport-sized, so the drift is cheap to run
            // continuously — no need to pause it during scroll.
            startLoop();
        }
        document.addEventListener("visibilitychange", onVisibility);
        window.addEventListener("resize", onResize);
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseleave", onLeave);

        // A viewport-sized sticky canvas changes size only on a real viewport
        // resize, which the window "resize" event already covers — but observe
        // the element too so a width change from the sidebar toggling (no window
        // resize) still re-rasters the buffer to match its CSS box.
        const ro = new ResizeObserver(onResize);
        ro.observe(canvas);

        return () => {
            stopLoop();
            document.removeEventListener("visibilitychange", onVisibility);
            window.removeEventListener("resize", onResize);
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseleave", onLeave);
            ro.disconnect();
        };
    }, [density, reactive, accent, atomColor, bondColor]);

    return <canvas ref={canvasRef} style={VIEWPORT_CANVAS_STYLE} />;
}

// ── DNA helix ──────────────────────────────────────────────────────────────────

interface DnaHelixBgProps {
    accent: string;
    secondary: string;
    rungColor: string;
}

function DnaHelixBg({ accent, secondary, rungColor }: DnaHelixBgProps) {
    const canvasRef = React.useRef<HTMLCanvasElement>(null);

    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d")!;
        let w = 0, h = 0, t = 0;
        // The canvas positions itself with CSS sticky; this tracker exists only
        // to expose the live scroll offset that drives the helix's rotation.
        const scrollTracker = trackScrollOffset(canvas);
        let scroll = scrollTracker.get();

        // scroll → rotation: roughly one full turn per ~1570px scrolled.
        const SCROLL_TURN = 0.004;

        // Returns true only when the pixel dimensions actually changed — see
        // the matching comment in MoleculeFieldBg's `resize`.
        const resize = (): boolean => {
            // Cap at 2: above that the backing store grows quadratically
            // (a 3x display quadruples the pixels to clear+repaint every frame)
            // for no visible gain on a soft, blurry decorative background.
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const nextW = canvas.clientWidth;
            const nextH = canvas.clientHeight;
            if (nextW === w && nextH === h) return false;
            w = nextW;
            h = nextH;
            canvas.width = w * dpr;
            canvas.height = h * dpr;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            return true;
        };

        let raf = 0;
        let running = false;

        // Pure repaint at the current `t`/`scroll` — no time step, no rAF
        // scheduling. See the matching comment on MoleculeFieldBg's
        // `renderFrame`: this lets `onResize` repaint synchronously right
        // after reallocating the canvas, instead of leaving it blank until
        // the next independently-scheduled rAF tick.
        const renderFrame = () => {
            ctx.clearRect(0, 0, w, h);
            const cx = w * 0.82;
            const amp = 70;
            const step = 14;
            for (let y = 0; y < h + 40; y += step) {
                const phase = y * 0.025 + t + scroll * SCROLL_TURN;
                const x1 = cx + Math.sin(phase) * amp;
                const x2 = cx + Math.sin(phase + Math.PI) * amp;
                const depth1 = (Math.cos(phase) + 1) / 2;
                const depth2 = (Math.cos(phase + Math.PI) + 1) / 2;

                ctx.strokeStyle = rungColor;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(x1, y);
                ctx.lineTo(x2, y);
                ctx.stroke();

                ctx.fillStyle = accent;
                ctx.globalAlpha = 0.4 + depth1 * 0.5;
                ctx.beginPath();
                ctx.arc(x1, y, 3 + depth1 * 2, 0, Math.PI * 2);
                ctx.fill();

                ctx.fillStyle = secondary;
                ctx.globalAlpha = 0.4 + depth2 * 0.5;
                ctx.beginPath();
                ctx.arc(x2, y, 3 + depth2 * 2, 0, Math.PI * 2);
                ctx.fill();

                ctx.globalAlpha = 1;
            }
        };

        const draw = () => {
            if (!running) return;
            // Ease toward the live scroll offset so the helix turns smoothly
            // rather than snapping when the scroll position jumps (scrollbar
            // clicks, wheel bursts, momentum scrolling).
            scroll += (scrollTracker.get() - scroll) * 0.12;
            renderFrame();
            t += 0.006; // gentle idle drift; scrolling is the primary driver
            raf = requestAnimationFrame(draw);
        };

        const onResize = () => {
            if (!resize()) return;
            renderFrame();
        };

        // Honour reduced-motion (one static frame, no loop) and pause the loop
        // while the tab is hidden — see the matching comment in MoleculeFieldBg.
        const reduceMotion = window.matchMedia(
            "(prefers-reduced-motion: reduce)",
        ).matches;
        const startLoop = () => {
            if (reduceMotion || document.hidden || running) return;
            running = true;
            raf = requestAnimationFrame(draw);
        };
        const stopLoop = () => {
            running = false;
            cancelAnimationFrame(raf);
        };
        const onVisibility = () => {
            if (document.hidden) stopLoop();
            else startLoop();
        };

        resize();
        if (reduceMotion) {
            renderFrame();
        } else {
            // Viewport-sized canvas → cheap to keep repainting during scroll,
            // which is what makes the scroll-driven turn visible.
            startLoop();
        }
        document.addEventListener("visibilitychange", onVisibility);
        window.addEventListener("resize", onResize);

        // A viewport-sized canvas resizes only with the viewport/width; observe
        // it so a sidebar-toggle width change (no window resize) still re-rasters
        // the buffer to match its CSS box.
        const ro = new ResizeObserver(onResize);
        ro.observe(canvas);

        return () => {
            stopLoop();
            scrollTracker.cleanup();
            document.removeEventListener("visibilitychange", onVisibility);
            window.removeEventListener("resize", onResize);
            ro.disconnect();
        };
    }, [accent, secondary, rungColor]);

    return <canvas ref={canvasRef} style={VIEWPORT_CANVAS_STYLE} />;
}

// ── Paper grid ─────────────────────────────────────────────────────────────────

function PaperGridBg({ accent, svgOpacity }: { accent: string; svgOpacity: number }) {
    return (
        <div style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden" }}>
            <svg
                width="100%"
                height="100%"
                style={{ position: "absolute", inset: 0, opacity: svgOpacity }}
            >
                <defs>
                    <pattern id="pgrid" width="32" height="32" patternUnits="userSpaceOnUse">
                        <path d="M 32 0 L 0 0 0 32" fill="none" stroke="var(--border)" strokeWidth="0.5" />
                    </pattern>
                    <pattern id="pgrid-maj" width="160" height="160" patternUnits="userSpaceOnUse">
                        <rect width="160" height="160" fill="url(#pgrid)" />
                        <path d="M 160 0 L 0 0 0 160" fill="none" stroke="var(--border)" strokeWidth="1" />
                    </pattern>
                    <radialGradient id="pspot-a" cx="50%" cy="50%" r="50%">
                        <stop offset="0%" stopColor={accent} stopOpacity="0.18" />
                        <stop offset="100%" stopColor={accent} stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id="pspot-b" cx="50%" cy="50%" r="50%">
                        <stop offset="0%" stopColor={accent} stopOpacity="0.12" />
                        <stop offset="100%" stopColor={accent} stopOpacity="0" />
                    </radialGradient>
                </defs>
                <rect width="100%" height="100%" fill="url(#pgrid-maj)" />
                <circle cx="75%" cy="35%" r="340" fill="url(#pspot-a)" />
                <circle cx="20%" cy="80%" r="260" fill="url(#pspot-b)" />
            </svg>
        </div>
    );
}

// ── Public component ───────────────────────────────────────────────────────────

interface BiochemBgProps {
    variant: BgVariant;
}

function BiochemBgImpl({ variant }: BiochemBgProps) {
    const isDark = useIsDark();

    if (variant === "none") return null;

    const darkColors = {
        molAccent: "#58a6ff",
        molAtom: "rgba(139,148,158,0.45)",
        molBond: "rgb(139,148,158)",
        dnaAccent: "#3fb950",
        dnaSecondary: "#58a6ff",
        dnaRung: "rgba(139,148,158,0.28)",
        gridAccent: "#d29922",
        gridOpacity: 0.55,
    };

    const lightColors = {
        molAccent: "#0969da",
        molAtom: "rgba(80,90,110,0.30)",
        molBond: "rgb(80,90,110)",
        dnaAccent: "#1a7f37",
        dnaSecondary: "#0969da",
        dnaRung: "rgba(80,90,110,0.20)",
        gridAccent: "#9a6700",
        gridOpacity: 0.38,
    };

    const c = isDark ? darkColors : lightColors;

    return (
        // No `overflow: hidden` here, deliberately: an overflow-clipped ancestor
        // becomes the scrollport for `position: sticky` descendants, and this
        // wrapper never scrolls — so clipping it would silently turn the canvas
        // children's stickiness into a no-op and let them scroll off the screen.
        // Nothing inside overflows it anyway (the canvases are `width: 100%`,
        // and PaperGridBg does its own clipping).
        <div
            aria-hidden
            style={{ position: "absolute", inset: 0, zIndex: 0, pointerEvents: "none" }}
        >
            {variant === "molecules" && (
                <MoleculeFieldBg
                    accent={c.molAccent}
                    atomColor={c.molAtom}
                    bondColor={c.molBond}
                />
            )}
            {variant === "dna" && (
                <DnaHelixBg
                    accent={c.dnaAccent}
                    secondary={c.dnaSecondary}
                    rungColor={c.dnaRung}
                />
            )}
            {variant === "grid" && (
                <PaperGridBg accent={c.gridAccent} svgOpacity={c.gridOpacity} />
            )}
        </div>
    );
}

// Memoised: the background is purely decorative and only depends on `variant`,
// so it should not re-render when a parent layout re-renders (e.g. Canvas state
// updates, accordions toggling).
export const BiochemBg = React.memo(BiochemBgImpl);
