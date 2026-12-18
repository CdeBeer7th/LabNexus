// src/components/modals/ShareModal.tsx

import { useState } from "react";
import type { FormEvent, ChangeEvent } from "react";
import { MailIcon, Trash2, Edit2, Eye, Clock } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Field, FieldLabel, FieldError } from "@/components/ui/field";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { InfoTooltip } from "@/components/common/InfoTooltip";

interface PendingInvitation {
  email: string;
  permission_level: "edit" | "view";
}

interface ShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  onShare: (email: string, editPermission: boolean) => void;
  loading: boolean;
  viewUsers: string[];
  editUsers: string[];
  pendingInvitations: PendingInvitation[];
  handleRevokeAccess: (
    user: string,
    editPermission: boolean,
    viewPermission: boolean
  ) => void;
  revokePermissions: string | null;
}

interface UserListProps {
  users: string[];
  title: string;
  icon: LucideIcon;
  editPermission?: boolean;
  viewPermission?: boolean;
  handleRevokeAccess: (
    user: string,
    editPermission: boolean,
    viewPermission: boolean
  ) => void;
  revokePermissions: string | null;
}

const UserList = ({
  users,
  title,
  icon: Icon,
  editPermission = false,
  viewPermission = false,
  handleRevokeAccess,
  revokePermissions,
}: UserListProps) => (
  <div className="flex flex-col gap-2">
    <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
      <Icon className="size-4" />
      {title} ({users.length})
    </div>
    {users.map((user) => (
      <div
        key={user}
        className="flex items-center justify-between rounded-lg bg-muted/50 p-2"
      >
        <div className="flex items-center gap-2">
          <MailIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">{user}</span>
        </div>

        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() =>
                  handleRevokeAccess(user, editPermission, viewPermission)
                }
                className="text-destructive hover:text-destructive"
                aria-label="Revoke access"
              >
                {revokePermissions === user ? (
                  <Spinner />
                ) : (
                  <Trash2 className="size-4" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>Revoke access</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
    ))}
  </div>
);

interface PendingListProps {
  invitations: PendingInvitation[];
  title: string;
  icon: LucideIcon;
}

const PendingList = ({ invitations, title, icon: Icon }: PendingListProps) => (
  <div className="flex flex-col gap-2">
    <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
      <Icon className="size-4" />
      {title} ({invitations.length})
    </div>
    {invitations.map((inv) => (
      <div
        key={`${inv.email}-${inv.permission_level}`}
        className="flex items-center justify-between rounded-lg border border-dashed border-border bg-muted/30 p-2"
      >
        <div className="flex items-center gap-2">
          <MailIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium text-muted-foreground">
            {inv.email}
          </span>
        </div>
        <span className="text-xs text-muted-foreground">Pending</span>
      </div>
    ))}
  </div>
);

const ShareModal = ({
  isOpen,
  onClose,
  onShare,
  loading,
  viewUsers,
  editUsers,
  pendingInvitations,
  handleRevokeAccess,
  revokePermissions,
}: ShareModalProps) => {
  const [email, setEmail] = useState("");
  const [editPermission, setEditPermission] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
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

  const pendingEdit = (pendingInvitations || []).filter(
    (p) => p.permission_level === "edit"
  );
  const pendingView = (pendingInvitations || []).filter(
    (p) => p.permission_level === "view"
  );

  const hasAny =
    editUsers.length > 0 ||
    viewUsers.length > 0 ||
    pendingEdit.length > 0 ||
    pendingView.length > 0;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Share Workspace</DialogTitle>
          <DialogDescription>
            Invite collaborators by email to view or edit this workspace.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <Field data-invalid={!!emailError}>
            <FieldLabel htmlFor="share-email">Share with Email</FieldLabel>
            <InputGroup>
              <InputGroupAddon>
                <MailIcon />
              </InputGroupAddon>
              <InputGroupInput
                id="share-email"
                type="email"
                value={email}
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  setEmail(e.target.value);
                  if (emailError) setEmailError(null);
                }}
                placeholder="colleague@example.com"
                aria-invalid={!!emailError}
                required
              />
            </InputGroup>
            <FieldError errors={emailError ? [{ message: emailError }] : undefined} />
          </Field>

          <div className="flex items-center gap-2">
            <Checkbox
              id="edit-permission"
              checked={editPermission}
              onCheckedChange={(checked) => setEditPermission(!!checked)}
            />
            <Label htmlFor="edit-permission">Allow editing</Label>
            <InfoTooltip>
              Edit access lets this person change vessels, species, reactions,
              measurements, and other document content — it also allows them
              to delete files in this workspace. Leave unchecked for
              view-only (read) access.
            </InfoTooltip>
          </div>

          <div className="relative my-2 flex items-center">
            <div className="flex-1 border-t border-border"></div>
            <span className="px-3 text-xs text-muted-foreground">
              Shared With
            </span>
            <div className="flex-1 border-t border-border"></div>
          </div>

          <div className="flex max-h-64 flex-col gap-6 overflow-y-auto">
            {loading ? (
              <div className="flex justify-center">
                <Spinner className="size-6 text-muted-foreground" />
              </div>
            ) : !hasAny ? (
              <p className="text-center text-sm text-muted-foreground">
                This workspace hasn't been shared with anyone yet
              </p>
            ) : (
              <>
                {editUsers.length > 0 && (
                  <UserList
                    users={editUsers}
                    title="Can Edit"
                    icon={Edit2}
                    editPermission={true}
                    handleRevokeAccess={handleRevokeAccess}
                    revokePermissions={revokePermissions}
                  />
                )}

                {viewUsers.length > 0 && (
                  <UserList
                    users={viewUsers}
                    title="Can View"
                    icon={Eye}
                    viewPermission={true}
                    handleRevokeAccess={handleRevokeAccess}
                    revokePermissions={revokePermissions}
                  />
                )}

                {(pendingEdit.length > 0 || pendingView.length > 0) && (
                  <>
                    {pendingEdit.length > 0 && (
                      <PendingList
                        invitations={pendingEdit}
                        title="Pending Edit Invite"
                        icon={Clock}
                      />
                    )}
                    {pendingView.length > 0 && (
                      <PendingList
                        invitations={pendingView}
                        title="Pending View Invite"
                        icon={Clock}
                      />
                    )}
                  </>
                )}
              </>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={loading}>
              {loading && <Spinner />}
              Share
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default ShareModal;
