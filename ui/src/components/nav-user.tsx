import { useMemo } from "react";
import { EllipsisVertical, LogOut, Settings, ShieldCheck } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";

import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem,
    useSidebar,
} from "@/components/ui/sidebar";
import { isAdminUser, useAuth } from "@/contexts/auth-context";
import { prefetch } from "@/lib/route-prefetch";
import { initialsFor, UserMonogram } from "@/components/user-monogram";

export function NavUser() {
    const { isMobile } = useSidebar();
    const { user, logout } = useAuth();
    const navigate = useNavigate();

    // In the sidebar's render path on every navigation — compute once per user.
    const initials = useMemo(() => initialsFor(user?.display_name), [user?.display_name]);

    if (!user) return null;

    const handleLogout = async () => {
        await logout();
        toast.info("Logged out successfully");
        navigate("/");
    };

    return (
        <SidebarMenu>
            <SidebarMenuItem>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <SidebarMenuButton
                            size="lg"
                            className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground h-12 cursor-pointer rounded-lg"
                        >
                            <UserMonogram initials={initials} />
                            <div className="grid flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
                                <span className="truncate text-[13px] font-semibold">
                                    {user.display_name}
                                </span>
                                <span className="text-subtle-foreground truncate text-[11px]">
                                    {user.email}
                                </span>
                            </div>
                            <EllipsisVertical className="text-subtle-foreground ml-auto size-4 group-data-[collapsible=icon]:hidden" />
                        </SidebarMenuButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                        className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
                        side={isMobile ? "bottom" : "right"}
                        align="end"
                        sideOffset={4}
                    >
                        <DropdownMenuLabel className="p-0 font-normal">
                            <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                                <UserMonogram initials={initials} />
                                <div className="grid flex-1 text-left text-sm leading-tight">
                                    <span className="truncate font-semibold">
                                        {user.display_name}
                                    </span>
                                    <span className="text-subtle-foreground truncate text-xs">
                                        {user.email}
                                    </span>
                                </div>
                            </div>
                        </DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                            <DropdownMenuItem
                                className="cursor-pointer"
                                onPointerEnter={() => prefetch("settings")}
                                onClick={() => navigate("/settings")}
                            >
                                <Settings />
                                Settings
                            </DropdownMenuItem>
                            {isAdminUser(user) && (
                                <DropdownMenuItem
                                    className="cursor-pointer"
                                    onPointerEnter={() => prefetch("admin")}
                                    onClick={() => navigate("/admin")}
                                >
                                    <ShieldCheck />
                                    Admin
                                </DropdownMenuItem>
                            )}
                        </DropdownMenuGroup>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                            className="cursor-pointer"
                            onClick={handleLogout}
                        >
                            <LogOut />
                            Log out
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </SidebarMenuItem>
        </SidebarMenu>
    );
}
