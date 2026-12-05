import * as Primitive from "@ui-sdk/react/dialog"
import { X } from "lucide-react"

import { buttonVariants } from "./button.jsx"
import { cn } from "./utils.js"

const Dialog = Primitive.Dialog
const DialogTrigger = Primitive.DialogTrigger

function DialogOverlay({ className, ...props }) {
  return (
    <Primitive.DialogBackdrop
      data-slot="dialog-backdrop"
      className={cn(
        "fixed inset-0 bg-[var(--backdrop)] backdrop-blur-[2px] transition-opacity duration-[var(--duration-base)] ease-[var(--ease-out)] data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none",
        className
      )}
      {...props}
    />
  )
}

/** @param {import("react").ComponentProps<typeof Primitive.DialogContent> & { showCloseButton?: boolean }} props */
function DialogContent({ className, children, showCloseButton = true, ...props }) {
  return (
    <>
      <DialogOverlay />
      <Primitive.DialogContent
        data-slot="dialog-content"
        className={cn(
          "fixed grid max-h-[calc(var(--visual-viewport-height,100dvh)-2rem)] w-[calc(100%-2rem)] max-w-lg gap-4 overflow-y-auto overscroll-contain rounded-[var(--radius-xl)] border border-border bg-popover p-5 text-popover-foreground shadow-[var(--shadow-lg)] outline-none",
          "transition-[opacity,transform] duration-[var(--duration-base)] ease-[var(--ease-out)] data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none",
          "data-[presentation=dialog]:inset-0 data-[presentation=dialog]:m-auto data-[presentation=dialog]:h-fit data-[presentation=dialog]:data-starting-style:[transform:scale(0.97)] data-[presentation=dialog]:data-ending-style:[transform:scale(0.97)]",
          // The SDK drives the sheet's vertical position and drag with top and translate.
          "data-[presentation=sheet]:inset-x-0 data-[presentation=sheet]:w-full data-[presentation=sheet]:max-w-none data-[presentation=sheet]:max-h-[calc(var(--visual-viewport-height,100dvh)-max(.75rem,env(safe-area-inset-top)))]",
          "data-[presentation=sheet]:rounded-b-none data-[presentation=sheet]:border-x-0 data-[presentation=sheet]:border-b-0 data-[presentation=sheet]:pb-[max(1.25rem,env(safe-area-inset-bottom))] data-[presentation=sheet]:pl-[max(1.25rem,env(safe-area-inset-left))] data-[presentation=sheet]:pr-[max(1.25rem,env(safe-area-inset-right))]",
          "data-[presentation=sheet]:data-starting-style:[transform:translateY(1rem)] data-[presentation=sheet]:data-ending-style:[transform:translateY(1rem)]",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogClose aria-label="Close dialog" variant="ghost" size="icon" className="absolute end-2 top-2">
            <X aria-hidden="true" />
          </DialogClose>
        )}
      </Primitive.DialogContent>
    </>
  )
}

function DialogHeader({ className, ...props }) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-2 pe-10", className)} {...props} />
}

function DialogFooter({ className, ...props }) {
  return <div data-slot="dialog-footer" className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)} {...props} />
}

/** @param {import("react").ComponentProps<typeof Primitive.DialogTitle>} props */
function DialogTitle({ className, ...props }) {
  return <Primitive.DialogTitle data-slot="dialog-title" className={cn("font-[family-name:var(--font-display)] text-xl leading-tight font-bold uppercase tracking-[var(--tracking-display-xs)]", className)} {...props} />
}

function DialogDescription({ className, ...props }) {
  return <Primitive.DialogDescription data-slot="dialog-description" className={cn("text-sm text-muted-foreground", className)} {...props} />
}

function DialogClose({ className, variant = "outline", size, ...props }) {
  return (
    <Primitive.DialogClose
      data-slot="dialog-close"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}

export { Dialog, DialogTrigger, DialogContent, DialogOverlay, DialogHeader, DialogFooter, DialogTitle, DialogDescription, DialogClose }
