import * as Primitive from "@ui-sdk/react/field"

import { cn } from "./utils.js"

function Field({ className, ...props }) {
  return <Primitive.Field data-slot="field" className={cn("flex flex-col gap-2", className)} {...props} />
}

function FieldLabel({ className, ...props }) {
  return (
    <Primitive.FieldLabel
      data-slot="field-label"
      className={cn("text-sm font-medium data-disabled:opacity-70 data-invalid:text-[color:var(--danger-text,var(--destructive))]", className)}
      {...props}
    />
  )
}

function FieldDescription({ className, ...props }) {
  return (
    <Primitive.FieldDescription
      data-slot="field-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

function FieldError({ className, ...props }) {
  return <Primitive.FieldError data-slot="field-error" className={cn("text-sm text-[color:var(--danger-text,var(--destructive))]", className)} {...props} />
}

export { Field, FieldLabel, FieldDescription, FieldError }
