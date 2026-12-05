import * as Primitive from "@ui-sdk/react/toast"
import { X } from "lucide-react"

import { buttonVariants } from "./button.jsx"
import { cn } from "./utils.js"

const toast = Primitive.toast
const createToaster = Primitive.createToaster

function ToastRegion({ className, ...props }) {
  return (
    <Primitive.ToastRegion
      data-slot="toast-region"
      className={cn(
        "pointer-events-none m-4 w-sm max-w-[calc(100vw-2rem)] overflow-visible border-0 bg-transparent p-0 outline-none data-[align=center]:mx-0 [&>[data-slot=toast-list]]:flex [&>[data-slot=toast-list]]:flex-col [&>[data-slot=toast-list]]:gap-2 data-[side=bottom]:[&>[data-slot=toast-list]]:flex-col-reverse",
        className
      )}
      {...props}
    />
  )
}

function Toast({ className, ...props }) {
  return (
    <Primitive.Toast
      data-slot="toast"
      className={cn(
        "pointer-events-auto rounded-[var(--radius-lg)] border border-border bg-popover text-sm text-popover-foreground shadow-[var(--shadow-lg)] outline-none select-none focus-visible:ring-2 focus-visible:ring-ring data-[type=error]:border-[color:var(--danger-text,var(--destructive))]",
        "[translate:var(--toast-swipe-x,0px)_var(--toast-swipe-y,0px)] transition-[translate,opacity] duration-[var(--duration-base)] ease-[var(--ease-out)] data-starting-style:opacity-0 data-ending-style:opacity-0 data-swiping:transition-none motion-reduce:transition-none",
        className
      )}
      {...props}
    />
  )
}

function ToastContent({ className, ...props }) {
  return <div data-slot="toast-content" className={cn("flex flex-wrap items-center gap-2 p-3", className)} {...props} />
}

function ToastTitle({ className, ...props }) {
  return <Primitive.ToastTitle data-slot="toast-title" className={cn("font-semibold", className)} {...props} />
}

function ToastDescription({ className, ...props }) {
  return <Primitive.ToastDescription data-slot="toast-description" className={cn("text-muted-foreground", className)} {...props} />
}

function ToastAction({ className, ...props }) {
  return (
    <Primitive.ToastAction
      data-slot="toast-action"
      className={cn(buttonVariants({ variant: "outline", size: "sm" }), className)}
      {...props}
    />
  )
}

function ToastClose({ className, children, ...props }) {
  return (
    <Primitive.ToastClose
      data-slot="toast-close"
      aria-label={children ? undefined : "Dismiss notification"}
      className={cn(buttonVariants({ variant: "ghost", size: children ? "sm" : "icon" }), "text-muted-foreground", className)}
      {...props}
    >
      {children ?? <X aria-hidden="true" />}
    </Primitive.ToastClose>
  )
}

function Toaster({ toaster = toast, ...props }) {
  return (
    <ToastRegion toaster={toaster} {...props}>
      {(item) => (
        <Toast>
          <ToastContent>
            <div className="min-w-0 flex-1 wrap-anywhere">
              <ToastTitle />
              <ToastDescription />
            </div>
            <ToastAction />
            <ToastClose action={item.cancel?.onCancel}>{item.cancel?.label}</ToastClose>
          </ToastContent>
        </Toast>
      )}
    </ToastRegion>
  )
}

export { toast, createToaster, Toaster, ToastRegion, Toast, ToastContent, ToastTitle, ToastDescription, ToastAction, ToastClose }
