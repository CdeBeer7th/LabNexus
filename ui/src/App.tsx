import { lazy, Suspense, useEffect, useRef } from "react";
import {
    BrowserRouter,
    Navigate,
    Route,
    Routes,
    useLocation,
    useNavigate,
} from "react-router-dom";
import { Toaster } from "@/components/ui/sonner.js";
import { Spinner } from "@/components/ui/spinner";
import Login from "./components/auth/Login";
import ForgotPassword from "./components/auth/ForgotPassword";
import PrivateRoute from "./components/auth/PrivateRoute";
import Register from "./components/auth/Register";
import ReverifyPage from "./components/auth/ReverifyPage";
import ResendVerificationPage from "./components/auth/ResendVerificationPage";
import DashboardLayout from "./components/dash/DashboardLayout";
import DashLandingPage from "./components/dash/DashLandingPage";
import OAuthCallback from "./components/auth/OAuthCallback";
import VerifyCallback from "./components/auth/VerifyCallback";
import MFASetupPrompt from "./components/auth/MFASetupPrompt";
import ResetPassword from "./components/auth/ResetPassword";
import WorkspaceShareCallback from "./components/auth/WorkspaceShareCallback";
import LandingPage from "./components/landing/LandingPage";
import { LandingLayout } from "./components/landing/LandingLayout";
import AuthProvider from "./contexts/AuthContext";
import { useAuth } from "./contexts/auth-context";
import OmexShellProvider, { OmexDataProvider } from "./contexts/OmexContext";
import { ThemeProvider } from "./components/theme-provider";
import { WorkspacesProvider } from "./contexts/WorkspacesContext";
import { BiochemBgProvider } from "./contexts/BiochemBgContext";

const Canvas = lazy(() => import("./components/dash/Canvas"));
const ImportPage = lazy(() => import("./components/dash/ImportPage"));
const ExportPage = lazy(() => import("./components/dash/ExportPage"));
const ConvertPage = lazy(() => import("./components/dash/ConvertPage"));
const AnalysisPage = lazy(() => import("./components/analysis/AnalysisPage"));
const SettingsPage = lazy(() => import("./components/auth/SettingsPage"));
const AdminPage = lazy(() => import("./components/auth/AdminPage"));
const ManageFiles = lazy(() => import("./components/myfiles/ManageFiles"));
const MessagesPage = lazy(() => import("./components/messaging/MessagesPage"));
const PyProbe = lazy(() => import("./components/display/PyProbe"));
const Refs = lazy(() => import("./components/display/Refs"));
const DocsPage = lazy(() => import("./components/display/DocsPage"));
const EulaPage = lazy(() => import("./components/display/EulaPage"));

const RouteFallback = () => (
    <div className="flex h-48 items-center justify-center">
        <Spinner className="size-8 text-muted-foreground" />
    </div>
);

const CanvasRoute = () => (
    <OmexDataProvider>
        <Suspense fallback={<RouteFallback />}>
            <Canvas />
        </Suspense>
    </OmexDataProvider>
);

const AppRoutes = () => {
    const { user, captchaRequired } = useAuth();
    const location = useLocation();
    const navigate = useNavigate();
    // Where to send the user back to once reverification succeeds. A ref
    // (not state) because updating it must never itself trigger a render —
    // only the captchaRequired/pathname transition below should.
    const returnToRef = useRef<string | null>(null);

    useEffect(() => {
        const onReverifyRoute = location.pathname === "/reverify";
        if (captchaRequired && !onReverifyRoute) {
            // Navigate to a dedicated route instead of overlaying ReverifyPage
            // on top of the current one — the previous page unmounts (and any
            // <cap-widget> it had with it), so at most one CapJS challenge is
            // ever live in the DOM at a time.
            returnToRef.current = `${location.pathname}${location.search}`;
            navigate("/reverify", { replace: true });
        } else if (!captchaRequired && onReverifyRoute) {
            navigate(returnToRef.current ?? "/", { replace: true });
            returnToRef.current = null;
        }
    }, [captchaRequired, location.pathname, location.search, navigate]);

    return (
        <WorkspacesProvider key={user?.id ?? "anonymous"}>
            <Routes>
                {/* OAuth callbacks — no layout */}
                <Route
                    path="/oauth/callback/:provider"
                    element={<OAuthCallback />}
                />
                <Route
                    path="/auth/:provider/cookie/associate/callback"
                    element={<OAuthCallback />}
                />
                <Route
                    path="/auth/:provider/cookie/callback"
                    element={<OAuthCallback />}
                />
                <Route path="/auth/:provider" element={<OAuthCallback />} />

                {/* Static file passthrough */}
                <Route path="/staticz/*" />
                <Route path="/static/*" />

                {/* Standalone public pages (no navbar) */}
                <Route path="/recovery/:token" element={<ResetPassword />} />
                <Route path="/verify/:token" element={<VerifyCallback />} />
                <Route path="/reset" element={<ForgotPassword />} />
                <Route path="/register" element={<Register />} />
                <Route
                    path="/workspaces/claim/:token"
                    element={<WorkspaceShareCallback />}
                />
                <Route path="/login" element={<Login />} />
                <Route path="/reverify" element={<ReverifyPage />} />
                <Route path="/verify/resend" element={<ResendVerificationPage />} />
                <Route path="/mfa-setup-prompt" element={<MFASetupPrompt />} />

                {/* Landing page — LandingNavbar, full-width, public */}
                <Route element={<LandingLayout fullWidth />}>
                    <Route index element={<LandingPage />} />
                </Route>

                {/* Public pages with LandingNavbar, contained width */}
                <Route element={<LandingLayout />}>
                    <Route
                        path="/docs"
                        element={
                            <Suspense fallback={<RouteFallback />}>
                                <DocsPage />
                            </Suspense>
                        }
                    />
                    <Route
                        path="/prober"
                        element={
                            <Suspense fallback={<RouteFallback />}>
                                <PyProbe />
                            </Suspense>
                        }
                    />
                    <Route
                        path="/refs"
                        element={
                            <Suspense fallback={<RouteFallback />}>
                                <Refs />
                            </Suspense>
                        }
                    />
                    <Route
                        path="/eula"
                        element={
                            <Suspense fallback={<RouteFallback />}>
                                <EulaPage />
                            </Suspense>
                        }
                    />
                </Route>

                {/* Authenticated pages — sidebar dashboard, no top Navbar */}
                <Route
                    element={
                        <OmexShellProvider>
                            <PrivateRoute />
                        </OmexShellProvider>
                    }
                >
                    {/* Dashboard with sidebar */}
                    <Route path="/dash" element={<DashboardLayout />}>
                        <Route index element={<DashLandingPage />} />
                        <Route path=":workspaceId" element={<DashLandingPage />} />
                        <Route
                            path="import"
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <ImportPage />
                                </Suspense>
                            }
                        />
                        <Route path="canvas" element={<CanvasRoute />} />
                        <Route
                            path="export"
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <ExportPage />
                                </Suspense>
                            }
                        />
                        <Route
                            path="convert"
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <ConvertPage />
                                </Suspense>
                            }
                        />
                        <Route
                            path="analysis"
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <AnalysisPage />
                                </Suspense>
                            }
                        />
                        <Route
                            path=":workspaceId/import"
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <ImportPage />
                                </Suspense>
                            }
                        />
                        <Route path=":workspaceId/canvas" element={<CanvasRoute />} />
                        <Route
                            path=":workspaceId/canvas/:fileId"
                            element={<CanvasRoute />}
                        />
                        <Route
                            path=":workspaceId/export"
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <ExportPage />
                                </Suspense>
                            }
                        />
                        <Route
                            path=":workspaceId/convert"
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <ConvertPage />
                                </Suspense>
                            }
                        />
                        <Route
                            path=":workspaceId/analysis"
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <AnalysisPage />
                                </Suspense>
                            }
                        />
                    </Route>

                    {/* MyFiles inside dashboard layout */}
                    <Route path="/myfiles" element={<DashboardLayout />}>
                        <Route
                            index
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <ManageFiles />
                                </Suspense>
                            }
                        />
                    </Route>

                    {/* Direct messages inside dashboard layout */}
                    <Route path="/messages" element={<DashboardLayout />}>
                        <Route
                            index
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <MessagesPage />
                                </Suspense>
                            }
                        />
                    </Route>

                    {/* Account pages with landing navbar */}
                    <Route element={<LandingLayout />}>
                        <Route
                            path="/settings/:tab"
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <SettingsPage />
                                </Suspense>
                            }
                        />
                        <Route
                            path="/settings"
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <SettingsPage />
                                </Suspense>
                            }
                        />
                        <Route
                            path="/admin"
                            element={
                                <Suspense fallback={<RouteFallback />}>
                                    <AdminPage />
                                </Suspense>
                            }
                        />
                    </Route>
                </Route>

                {/* Catch-all */}
                <Route path="/*" element={<Navigate to="/" replace />} />
            </Routes>
        </WorkspacesProvider>
    );
};

const App = () => {
    return (
        <AuthProvider>
            <ThemeProvider defaultTheme="dark" storageKey="labnexus-theme">
                <BiochemBgProvider>
                    <BrowserRouter>
                        <AppRoutes />
                        <Toaster />
                    </BrowserRouter>
                </BiochemBgProvider>
            </ThemeProvider>
        </AuthProvider>
    );
};

export default App;
