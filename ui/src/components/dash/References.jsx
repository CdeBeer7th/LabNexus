import React from "react";
import {
  ChartSquareBarIcon,
  ClockIcon,
  LockClosedIcon,
  UserGroupIcon,
  ShareIcon,
  PencilIcon,
  EyeIcon,
} from "@heroicons/react/outline";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

const WorkspaceSection = ({
  title,
  workspaces,
  activeWorkspace,
  onSelect,
  icon: Icon,
  isSubSection,
}) => {
  if (!workspaces || workspaces.length === 0) return null;

  return (
    <div className={`${isSubSection ? "ml-4 mb-4" : "mb-6"}`}>
      <div className="flex items-center space-x-2 mb-3">
        <Icon
          className={`w-5 h-5 ${
            isSubSection ? "text-muted-foreground" : "text-primary"
          }`}
        />
        <h3 className={`${isSubSection ? "text-base" : "text-lg font-semibold"}`}>
          {title}
        </h3>
        <Badge className="text-xs">{workspaces.length}</Badge>
      </div>
      <div className="space-y-3">
        {workspaces.map((workspace) => (
          <div
            key={workspace.id}
            onClick={() => {
              onSelect(workspace.id);
            }}
            className={`rounded-lg bg-muted/50 shadow-md transition-all duration-200 hover:shadow-lg cursor-pointer
              ${activeWorkspace === workspace.id ? "ring-2 ring-primary" : ""}`}
          >
            <div className="p-4">
              <div className="flex items-center justify-between w-full">
                <div className="flex items-center space-x-3">
                  <ChartSquareBarIcon className="w-5 h-5 text-primary" />
                  <span className="text-lg font-medium">{workspace.name}</span>
                </div>
                <div className="flex items-center space-x-2">
                  <Badge variant="secondary" className="text-xs">
                    {workspace.files.length} files
                  </Badge>
                  {workspace.last_modified && (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="inline-flex">
                            <ClockIcon className="w-4 h-4 text-muted-foreground" />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>
                          {new Date(workspace.last_modified).toLocaleString()}
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                  {workspace.owner && (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="inline-flex">
                            <UserGroupIcon className="w-4 h-4 text-muted-foreground" />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>Owner: {workspace.owner}</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

const WorkspaceSections = ({
  workspaces,
  activeWorkspace,
  setActiveWorkspace,
  isDrawerOpen,
  setIsDrawerOpen,
}) => {
  if (!workspaces) return null;

  const ownedWorkspaces = workspaces.filter((w) => w.owned === true);
  const editableWorkspaces = workspaces.filter((w) => w.edit_access === true);
  const viewableWorkspaces = workspaces.filter(
    (w) => w.view_access === true && w.edit_access === false
  );

  const handleWorkspaceSelect = (workspaceId) => {
    setActiveWorkspace(workspaceId);
    setIsDrawerOpen(false);
  };

  return (
    <div className="flex-1 overflow-y-auto p-4">
      <WorkspaceSection
        title="My Workspaces"
        workspaces={ownedWorkspaces}
        activeWorkspace={activeWorkspace}
        onSelect={handleWorkspaceSelect}
        icon={UserGroupIcon}
      />

      {(editableWorkspaces.length > 0 || viewableWorkspaces.length > 0) && (
        <div className="mb-6">
          <div className="flex items-center space-x-2 mb-4">
            <ShareIcon className="w-5 h-5 text-primary" />
            <h3 className="text-lg font-semibold">Shared Workspaces</h3>
            <Badge className="text-xs">
              {editableWorkspaces.length + viewableWorkspaces.length}
            </Badge>
          </div>

          <WorkspaceSection
            title="Edit Access"
            workspaces={editableWorkspaces}
            activeWorkspace={activeWorkspace}
            onSelect={handleWorkspaceSelect}
            icon={PencilIcon}
            isSubSection
          />

          <WorkspaceSection
            title="View Access"
            workspaces={viewableWorkspaces}
            activeWorkspace={activeWorkspace}
            onSelect={handleWorkspaceSelect}
            icon={EyeIcon}
            isSubSection
          />
        </div>
      )}

      {!ownedWorkspaces.length &&
        !editableWorkspaces.length &&
        !viewableWorkspaces.length && (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground p-8">
            <ChartSquareBarIcon className="w-12 h-12 mb-4" />
            <p className="text-center">
              No workspaces available. Create one using the form below.
            </p>
          </div>
        )}
    </div>
  );
};

export default WorkspaceSections;
