import { LogOut, Settings, ShieldCheck, UserCircle } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface AvatarDropdownProps {
    display_name: string;
    email: string;
    fallback: string;
    src?: string;
    is_superuser?: boolean;
    logout: () => void;
}

export function AvatarDropdown({
    display_name,
    email,
    fallback,
    src,
    is_superuser = false,
    logout,
}: AvatarDropdownProps) {
    const navigate = useNavigate();
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="relative size-8 rounded-full">
                    <Avatar className="size-8">
                        <AvatarImage src={src} alt={display_name} />
                        <AvatarFallback className="text-xs font-medium">
                            {fallback}
                        </AvatarFallback>
                    </Avatar>
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-56" align="end" sideOffset={8}>
                <DropdownMenuLabel className="font-normal">
                    <div className="flex flex-col space-y-1">
                        <p className="text-sm font-medium leading-none">{display_name}</p>
                        <p className="text-xs leading-none text-muted-foreground">{email}</p>
                    </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                    <DropdownMenuItem
                        className="cursor-pointer"
                        onClick={() => navigate("/settings")}
                    >
                        <UserCircle />
                        Profile
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        className="cursor-pointer"
                        onClick={() => navigate("/settings")}
                    >
                        <Settings />
                        Settings
                    </DropdownMenuItem>
                    {is_superuser && (
                        <DropdownMenuItem
                            className="cursor-pointer"
                            onClick={() => navigate("/admin")}
                        >
                            <ShieldCheck />
                            Admin
                        </DropdownMenuItem>
                    )}
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={logout}>
                    <LogOut />
                    Log out
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
