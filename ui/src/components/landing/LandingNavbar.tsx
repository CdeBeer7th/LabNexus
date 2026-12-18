import { useState } from "react"
import {
    Menu,
    LayoutDashboard,
    X,
    BookOpen,
    Radio,
    FileText,
    Github,
    ArrowRight,
} from "lucide-react"
import { Link, useLocation } from "react-router-dom"
import { LogoMark } from "@/components/brand-logo"
import { Button } from "@/components/ui/button"
import {
    Sheet,
    SheetContent,
    SheetTrigger,
    SheetHeader,
    SheetTitle,
} from "@/components/ui/sheet"
import { ModeToggle } from "@/components/mode-toggle"
import { isAdminUser, useAuth } from "@/contexts/auth-context"
import { AvatarDropdown } from "@/components/ui/avatar-drop"
import { cn } from "@/lib/utils"
import { BgVariantControl } from "@/components/bg-variant-control"
import { TooltipProvider } from "@/components/ui/tooltip"
import { prefetch, type PrefetchableRoute } from "@/lib/route-prefetch"

const navigationItems: { name: string; href: string; icon: typeof FileText; prefetch: PrefetchableRoute }[] = [
    { name: "Documentation", href: "/docs", icon: FileText, prefetch: "docs" },
    { name: "References", href: "/refs", icon: BookOpen, prefetch: "refs" },
    { name: "pyProbe", href: "/prober", icon: Radio, prefetch: "prober" },
]

export function LandingNavbar() {
    const [isOpen, setIsOpen] = useState(false)
    const { user, logout } = useAuth()
    const location = useLocation()

    return (
        <header className="bg-background/85 supports-backdrop-filter:bg-background/70 sticky top-0 z-50 w-full border-b backdrop-blur-xl">
            <div className="mx-auto flex h-16 max-w-7xl items-center gap-7 px-4 sm:px-6 lg:px-10">
                <Link
                    to="/"
                    className="flex items-center gap-2.5 transition-opacity hover:opacity-80"
                    aria-label="LabNexus home"
                >
                    <LogoMark className="size-7" />
                    <span className="text-[16px] font-semibold tracking-[-0.015em]">LabNexus</span>
                </Link>

                {/* Desktop navigation */}
                <nav className="hidden items-center gap-5 md:flex">
                    {navigationItems.map((item) => {
                        const isActive = location.pathname === item.href
                        return (
                            <Link
                                key={item.name}
                                to={item.href}
                                onPointerEnter={() => prefetch(item.prefetch)}
                                className={cn(
                                    "text-sm transition-colors",
                                    isActive ? "text-brand font-semibold" : "text-muted-foreground hover:text-foreground",
                                )}
                            >
                                {item.name}
                            </Link>
                        )
                    })}
                </nav>

                <div className="flex-1" />

                {/* Desktop actions */}
                <div className="hidden items-center gap-2 md:flex">
                    <Button variant="ghost" size="icon" asChild className="text-muted-foreground">
                        <a
                            href="https://github.com/CdeBeer7th/LabNexus"
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="GitHub Repository"
                        >
                            <Github className="size-4" />
                        </a>
                    </Button>
                    <TooltipProvider>
                        <BgVariantControl variant="ghost" />
                    </TooltipProvider>
                    <ModeToggle />
                    {user ? (
                        <>
                            <Button variant="outline" asChild onPointerEnter={() => prefetch("import")}>
                                <Link to="/dash">
                                    <LayoutDashboard />
                                    Dashboard
                                </Link>
                            </Button>
                            <AvatarDropdown
                                display_name={user.display_name ?? ""}
                                email={user.email}
                                fallback={user.display_name?.slice(0, 2) ?? "U"}
                                is_superuser={isAdminUser(user)}
                                logout={async () => await logout()}
                            />
                        </>
                    ) : (
                        <>
                            <Button variant="ghost" asChild>
                                <Link to="/login">Sign In</Link>
                            </Button>
                            <Button asChild>
                                <Link to="/register">
                                    Get started free
                                    <ArrowRight />
                                </Link>
                            </Button>
                        </>
                    )}
                </div>

                {/* Mobile menu */}
                <Sheet open={isOpen} onOpenChange={setIsOpen}>
                    <SheetTrigger asChild className="md:hidden">
                        <Button variant="ghost" size="icon">
                            <Menu className="size-5" />
                            <span className="sr-only">Toggle menu</span>
                        </Button>
                    </SheetTrigger>
                    <SheetContent
                        side="right"
                        className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:w-[400px] [&>button]:hidden"
                    >
                        <div className="flex h-full flex-col">
                            <SheetHeader className="space-y-0 border-b p-4 pb-3">
                                <div className="flex items-center gap-2.5">
                                    <LogoMark className="size-6" />
                                    <SheetTitle className="text-base font-semibold">LabNexus</SheetTitle>
                                    <div className="ml-auto flex items-center gap-1">
                                        <Button variant="ghost" size="icon-sm" asChild>
                                            <a
                                                href="https://github.com/CdeBeer7th/LabNexus"
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                aria-label="GitHub Repository"
                                            >
                                                <Github className="size-4" />
                                            </a>
                                        </Button>
                                        <TooltipProvider>
                                            <BgVariantControl variant="ghost" />
                                        </TooltipProvider>
                                        <ModeToggle variant="ghost" />
                                        <Button
                                            variant="ghost"
                                            size="icon-sm"
                                            onClick={() => setIsOpen(false)}
                                            aria-label="Close menu"
                                        >
                                            <X className="size-4" />
                                        </Button>
                                    </div>
                                </div>
                            </SheetHeader>

                            <nav className="flex flex-1 flex-col gap-1 overflow-y-auto p-4">
                                {navigationItems.map((item) => {
                                    const Icon = item.icon
                                    const isActive = location.pathname === item.href
                                    return (
                                        <Link
                                            key={item.name}
                                            to={item.href}
                                            className={cn(
                                                "flex items-center gap-3 rounded-lg px-3 py-2.5 text-[15px] font-medium transition-colors",
                                                isActive ? "bg-brand-wash text-brand" : "hover:bg-accent",
                                            )}
                                            onClick={() => setIsOpen(false)}
                                        >
                                            <Icon className="size-4" />
                                            {item.name}
                                        </Link>
                                    )
                                })}
                            </nav>

                            <div className="flex flex-col gap-3 border-t p-4">
                                <Button variant="outline" size="lg" asChild className="w-full">
                                    <Link to="/dash" onClick={() => setIsOpen(false)}>
                                        <LayoutDashboard />
                                        Dashboard
                                    </Link>
                                </Button>

                                {user ? (
                                    <Button
                                        variant="outline"
                                        size="lg"
                                        className="w-full"
                                        onClick={async () => {
                                            await logout()
                                            setIsOpen(false)
                                            window.location.href = "/"
                                        }}
                                    >
                                        Log out
                                    </Button>
                                ) : (
                                    <div className="grid grid-cols-2 gap-3">
                                        <Button variant="outline" size="lg" asChild>
                                            <Link to="/login" onClick={() => setIsOpen(false)}>
                                                Sign In
                                            </Link>
                                        </Button>
                                        <Button asChild size="lg">
                                            <Link to="/register" onClick={() => setIsOpen(false)}>
                                                Get started
                                            </Link>
                                        </Button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </SheetContent>
                </Sheet>
            </div>
        </header>
    )
}
