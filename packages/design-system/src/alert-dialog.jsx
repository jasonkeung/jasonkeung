import * as Primitive from "@ui-sdk/react/alert-dialog"

import { Button, buttonVariants } from "./button.jsx"
import { cn } from "./utils.js"

const AlertDialog = Primitive.AlertDialog
const AlertDialogTrigger = Primitive.AlertDialogTrigger

function AlertDialogOverlay({ className, ...props }) {
  return (
    <Primitive.AlertDialogBackdrop
      data-slot="alert-dialog-backdrop"
      className={cn(
        "fixed inset-0 bg-[var(--backdrop)] backdrop-blur-[2px] transition-opacity duration-[var(--duration-base)] ease-[var(--ease-out)] data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none",
        className
      )}
      {...props}
    />
  )
}

function AlertDialogContent({ className, ...props }) {
  return (
    <>
      <AlertDialogOverlay />
      <Primitive.AlertDialogContent
        data-slot="alert-dialog-content"
        className={cn(
          "fixed inset-0 m-auto grid h-fit max-h-[calc(var(--visual-viewport-height,100dvh)-2rem)] w-[calc(100%-2rem)] max-w-md gap-4 overflow-y-auto overscroll-contain rounded-[var(--radius-xl)] border border-border bg-popover p-5 text-popover-foreground shadow-[var(--shadow-lg)] outline-none",
          "transition-[opacity,transform] duration-[var(--duration-base)] ease-[var(--ease-out)] data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none data-starting-style:[transform:scale(0.97)] data-ending-style:[transform:scale(0.97)]",
          className
        )}
        {...props}
      />
    </>
  )
}

function AlertDialogHeader({ className, ...props }) {
  return <div data-slot="alert-dialog-header" className={cn("flex flex-col gap-2", className)} {...props} />
}

function AlertDialogFooter({ className, ...props }) {
  return <div data-slot="alert-dialog-footer" className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)} {...props} />
}

function AlertDialogMedia({ className, ...props }) {
  return (
    <div
      data-slot="alert-dialog-media"
      className={cn("mb-2 grid size-11 place-items-center rounded-[var(--radius-md)] bg-muted [&_svg:not([class*='size-'])]:size-5", className)}
      {...props}
    />
  )
}

function AlertDialogTitle({ className, ...props }) {
  return <Primitive.AlertDialogTitle data-slot="alert-dialog-title" className={cn("font-[family-name:var(--font-display)] text-xl leading-tight font-bold uppercase tracking-[var(--tracking-display-xs)]", className)} {...props} />
}

function AlertDialogDescription({ className, ...props }) {
  return <Primitive.AlertDialogDescription data-slot="alert-dialog-description" className={cn("text-sm text-muted-foreground", className)} {...props} />
}

function AlertDialogClose({ className, variant, size, ...props }) {
  return (
    <Primitive.AlertDialogClose
      data-slot="alert-dialog-close"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}

function AlertDialogCancel(props) {
  return <AlertDialogClose data-slot="alert-dialog-cancel" variant="outline" {...props} />
}

function AlertDialogAction(props) {
  return <Button data-slot="alert-dialog-action" {...props} />
}

export {
  AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogOverlay, AlertDialogHeader, AlertDialogFooter,
  AlertDialogTitle, AlertDialogDescription, AlertDialogMedia, AlertDialogCancel, AlertDialogAction, AlertDialogClose,
}
