import { Outlet } from "react-router-dom"
import { LandingNavbar } from "./LandingNavbar"
import { BiochemBg } from "@/components/BiochemBg"
import { useBiochemBg } from "@/contexts/BiochemBgContext"

interface LandingLayoutProps {
    fullWidth?: boolean
}

export function LandingLayout({ fullWidth = false }: LandingLayoutProps) {
    const { bgVariant } = useBiochemBg()

    return (
        <div className="relative flex min-h-screen flex-col">
            <BiochemBg variant={bgVariant} />
            <LandingNavbar />
            <main className="relative z-10 flex-1">
                {fullWidth ? (
                    <Outlet />
                ) : (
                    <div className="mx-auto mb-4 max-w-7xl px-3 py-3 sm:px-5 sm:py-4 lg:px-8 lg:py-6">
                        <Outlet />
                    </div>
                )}
            </main>
        </div>
    )
}
