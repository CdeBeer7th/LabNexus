"use client"

import * as React from "react"
import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50",
        className
      )}
      {...props}
    />
  )
}

/**
 * Three widths, named by purpose rather than picked per file:
 *  - `sm` — confirm / short form (32rem)
 *  - `md` — standard form (42rem)
 *  - `lg` — workbench: reaction, equation, plate, spectrometer link (48rem, capped)
 */
export type DialogSize = "sm" | "md" | "lg"

const DIALOG_SIZE_CLASS: Record<DialogSize, string> = {
  sm: "sm:max-w-lg",
  md: "sm:max-w-2xl",
  lg: "sm:max-w-3xl",
}

/**
 * The primitive owns the viewport cap and the scrolling. Two layouts:
 *
 *  1. Default — a padded grid that scrolls as a whole (short dialogs).
 *  2. With a `DialogBody` child — a flex column where the header and footer
 *     stay put and only the body scrolls, so a tall form's title and submit
 *     button never leave the screen. Detected with `:has()`, so call sites
 *     opt in just by wrapping their form fields in `<DialogBody>`.
 *
 * Call sites should not re-declare `max-h` / `overflow` on this element —
 * doing so trades the `dvh` unit chosen here for `vh`, which is wrong on
 * mobile Safari where the toolbar resizes the viewport.
 */
function DialogContent({
  className,
  children,
  showCloseButton = true,
  size = "sm",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  size?: DialogSize
}) {
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-size={size}
        className={cn(
          "group/dialog bg-card text-card-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-2xl border p-6 shadow-xl duration-200 outline-none max-h-[90dvh] overflow-y-auto",
          "has-data-[slot=dialog-body]:flex has-data-[slot=dialog-body]:flex-col has-data-[slot=dialog-body]:gap-0 has-data-[slot=dialog-body]:overflow-hidden has-data-[slot=dialog-body]:p-0",
          DIALOG_SIZE_CLASS[size],
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="ring-offset-background focus:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground text-subtle-foreground hover:text-foreground absolute top-4 right-4 rounded-sm transition-colors focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex flex-col gap-1.5 text-center sm:text-left",
        "group-has-data-[slot=dialog-body]/dialog:shrink-0 group-has-data-[slot=dialog-body]/dialog:border-b group-has-data-[slot=dialog-body]/dialog:px-6 group-has-data-[slot=dialog-body]/dialog:pt-5 group-has-data-[slot=dialog-body]/dialog:pb-4",
        className
      )}
      {...props}
    />
  )
}

/**
 * The one scroll region of a tall dialog. Wrap the form fields in it and
 * the header/footer around it stay fixed — see `DialogContent`.
 */
function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-body"
      className={cn(
        "content-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5",
        className
      )}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end",
        "group-has-data-[slot=dialog-body]/dialog:shrink-0 group-has-data-[slot=dialog-body]/dialog:border-t group-has-data-[slot=dialog-body]/dialog:bg-raised group-has-data-[slot=dialog-body]/dialog:px-6 group-has-data-[slot=dialog-body]/dialog:py-3.5",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

/**
 * Left-aligned slot inside `DialogFooter` for the reason a submit is blocked
 * ("Stoichiometry for NAD⁺ is missing") — next to the button, which is where
 * the user looks after clicking a dead control. Renders nothing when empty.
 */
function DialogFooterNote({
  className,
  tone = "warning",
  children,
  ...props
}: React.ComponentProps<"span"> & { tone?: "warning" | "danger" | "muted" }) {
  if (!children) return null
  return (
    <span
      data-slot="dialog-footer-note"
      className={cn(
        "inline-flex min-w-0 flex-1 items-center gap-1.5 text-xs sm:mr-auto [&_svg]:size-3.5 [&_svg]:shrink-0",
        tone === "warning" && "text-warning",
        tone === "danger" && "text-danger",
        tone === "muted" && "text-subtle-foreground",
        className
      )}
      {...props}
    >
      {children}
    </span>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-lg leading-tight font-semibold tracking-[-0.012em]", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-muted-foreground text-sm leading-relaxed", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogFooterNote,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
