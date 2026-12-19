import React, { useMemo, useState } from "react";
import {
    type ColumnDef,
    flexRender,
    getCoreRowModel,
    getPaginationRowModel,
    getSortedRowModel,
    type SortingState,
    useReactTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, Mail, Send } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
    InputGroup,
    InputGroupAddon,
    InputGroupButton,
    InputGroupInput,
} from "@/components/ui/input-group";
import { Field, FieldError } from "@/components/ui/field";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";

type AccessRecord = {
    email: string;
    role: "Edit" | "View";
    pending: boolean;
};

const ManageAccessModal = ({
    isOpen,
    onClose,
    workspace,
    onShare,
    shareLoading,
    handleRevokeAccess,
    revokeLoading,
}: {
    isOpen: boolean;
    onClose: () => void;
    workspace: any;
    onShare: (email: string, editPermission: boolean) => void;
    shareLoading: boolean;
    handleRevokeAccess: (email: string, isEdit: boolean, isView: boolean) => void;
    revokeLoading: string | null;
}) => {
    const [email, setEmail] = useState("");
    const [editPermission, setEditPermission] = useState(false);
    const [emailError, setEmailError] = useState<string | null>(null);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!email.trim()) {
            setEmailError("Email is required.");
            return;
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
            setEmailError("Enter a valid email address.");
            return;
        }
        setEmailError(null);
        onShare(email, editPermission);
        setEmail("");
        setEditPermission(false);
    };

    const data = useMemo<AccessRecord[]>(() => {
        if (!workspace) return [];
        const records: AccessRecord[] = [];
        (workspace.edit_emails || []).forEach((em: string) => {
            records.push({ email: em, role: "Edit", pending: false });
        });
        (workspace.view_emails || []).forEach((em: string) => {
            records.push({ email: em, role: "View", pending: false });
        });
        (workspace.pending_invitations || []).forEach(
            (inv: { email: string; permission_level: string }) => {
                records.push({
                    email: inv.email,
                    role: inv.permission_level === "edit" ? "Edit" : "View",
                    pending: true,
                });
            },
        );
        return records;
    }, [workspace]);

    const acceptedCount = data.filter((r) => !r.pending).length;
    const pendingCount = data.filter((r) => r.pending).length;

    const [sorting, setSorting] = useState<SortingState>([]);

    const columns: ColumnDef<AccessRecord>[] = [
        {
            accessorKey: "email",
            header: ({ column }) => (
                <Button
                    variant="ghost"
                    onClick={() =>
                        column.toggleSorting(column.getIsSorted() === "asc")
                    }
                >
                    User Email
                    {column.getIsSorted() === "asc" ? (
                        <ArrowUp className="ml-2 size-4" />
                    ) : column.getIsSorted() === "desc" ? (
                        <ArrowDown className="ml-2 size-4" />
                    ) : (
                        <ArrowUpDown className="ml-2 size-4 opacity-50" />
                    )}
                </Button>
            ),
            cell: ({ row }) => (
                <div className="lowercase pl-4">{row.getValue("email")}</div>
            ),
        },
        {
            accessorKey: "role",
            header: "Access Level",
            cell: ({ row }) => (
                <Badge
                    variant={row.original.role === "Edit" ? "default" : "secondary"}
                >
                    {row.original.role}
                </Badge>
            ),
        },
        {
            id: "status",
            header: "Status",
            cell: ({ row }) => {
                const record = row.original;
                return (
                    <Badge
                        variant={record.pending ? "outline" : "default"}
                        className={
                            record.pending
                                ? "text-muted-foreground"
                                : ""
                        }
                    >
                        {record.pending ? "Pending" : "Accepted"}
                    </Badge>
                );
            },
        },
        {
            id: "actions",
            enableHiding: false,
            cell: ({ row }) => {
                const record = row.original;
                const isRevoking = revokeLoading === record.email;
                return (
                    <div className="text-right">
                        <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:text-destructive hover:bg-destructive/10"
                            onClick={() =>
                                handleRevokeAccess(
                                    record.email,
                                    record.role === "Edit",
                                    record.role === "View",
                                )
                            }
                            disabled={isRevoking}
                        >
                            {isRevoking ? "Revoking..." : "Revoke"}
                        </Button>
                    </div>
                );
            },
        },
    ];

    const table = useReactTable({
        data,
        columns,
        onSortingChange: setSorting,
        getCoreRowModel: getCoreRowModel(),
        getPaginationRowModel: getPaginationRowModel(),
        getSortedRowModel: getSortedRowModel(),
        state: { sorting },
    });

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
            <DialogContent size="md">
                <DialogHeader>
                    <DialogTitle>Share & Manage Access</DialogTitle>
                    <DialogDescription>
                        Invite users and manage who has access to this workspace.
                    </DialogDescription>
                </DialogHeader>

                {/* -- Invite form -- */}
                <form onSubmit={handleSubmit} className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                        <Label htmlFor="share-email">Share with</Label>
                        <div className="flex items-center gap-2">
                            <Checkbox
                                id="edit-perm"
                                checked={editPermission}
                                onCheckedChange={(v) =>
                                    setEditPermission(v === true)
                                }
                            />
                            <Label
                                htmlFor="edit-perm"
                                className="text-sm font-normal"
                            >
                                Allow editing
                            </Label>
                        </div>
                    </div>
                    <Field data-invalid={!!emailError}>
                        <InputGroup>
                            <InputGroupAddon>
                                <Mail />
                            </InputGroupAddon>
                            <InputGroupInput
                                id="share-email"
                                type="email"
                                value={email}
                                onChange={(e) => {
                                    setEmail(e.target.value);
                                    if (emailError) setEmailError(null);
                                }}
                                placeholder="colleague@example.com"
                                aria-invalid={!!emailError}
                                required
                            />
                            <InputGroupAddon align="inline-end">
                                <InputGroupButton
                                    type="submit"
                                    variant="default"
                                    size="sm"
                                    disabled={shareLoading}
                                    className="gap-2"
                                >
                                    <Send className="size-4" />
                                    {shareLoading ? "Sending..." : "Share"}
                                </InputGroupButton>
                            </InputGroupAddon>
                        </InputGroup>
                        <FieldError errors={emailError ? [{ message: emailError }] : undefined} />
                    </Field>
                </form>

                <Separator />

                {/* -- Access list -- */}
                <div className="flex flex-col gap-3">
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Badge variant="secondary" className="font-normal">
                            {acceptedCount} accepted
                        </Badge>
                        <Badge variant="outline" className="font-normal">
                            {pendingCount} pending
                        </Badge>
                    </div>

                    <div className="rounded-md border">
                        <Table>
                            <TableHeader>
                                {table.getHeaderGroups().map((hg) => (
                                    <TableRow key={hg.id}>
                                        {hg.headers.map((header) => (
                                            <TableHead key={header.id}>
                                                {header.isPlaceholder
                                                    ? null
                                                    : flexRender(
                                                          header.column.columnDef
                                                              .header,
                                                          header.getContext(),
                                                      )}
                                            </TableHead>
                                        ))}
                                    </TableRow>
                                ))}
                            </TableHeader>
                            <TableBody>
                                {table.getRowModel().rows?.length ? (
                                    table.getRowModel().rows.map((row) => (
                                        <TableRow key={row.id}>
                                            {row.getVisibleCells().map((cell) => (
                                                <TableCell key={cell.id}>
                                                    {flexRender(
                                                        cell.column.columnDef
                                                            .cell,
                                                        cell.getContext(),
                                                    )}
                                                </TableCell>
                                            ))}
                                        </TableRow>
                                    ))
                                ) : (
                                    <TableRow>
                                        <TableCell
                                            colSpan={columns.length}
                                            className="h-24 text-center text-muted-foreground"
                                        >
                                            No users have access to this workspace
                                            yet.
                                        </TableCell>
                                    </TableRow>
                                )}
                            </TableBody>
                        </Table>
                    </div>
                </div>

                <DialogFooter>
                    <div className="flex w-full items-center justify-between">
                        <span className="text-sm text-muted-foreground">
                            {table.getFilteredRowModel().rows.length} user(s)
                        </span>
                        <div className="flex gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => table.previousPage()}
                                disabled={!table.getCanPreviousPage()}
                            >
                                Previous
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => table.nextPage()}
                                disabled={!table.getCanNextPage()}
                            >
                                Next
                            </Button>
                        </div>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};

export default ManageAccessModal;
