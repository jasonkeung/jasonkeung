import { cva } from "class-variance-authority"

import { cn } from "./utils.js"

const badgeVariants = cva(
  "inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-[var(--radius-pill)] border px-2 py-0.5 font-[family-name:var(--font-mono)] text-xs tracking-[var(--tracking-label)] [&_svg]:size-3 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border-border bg-muted text-muted-foreground",
        strong: "border-primary bg-primary text-primary-foreground",
        accent: "border-current/20 bg-[color-mix(in_srgb,var(--state-success)_12%,var(--surface-card))] text-[color:var(--accent-text)]",
        danger: "border-current/20 bg-[color-mix(in_srgb,var(--state-danger)_12%,var(--surface-card))] text-[color:var(--danger-text)]",
        warning: "border-current/20 bg-[color-mix(in_srgb,var(--state-warning)_16%,var(--surface-card))] text-[color:var(--warning-text)]",
        info: "border-current/20 bg-[color-mix(in_srgb,var(--state-info)_14%,var(--surface-card))] text-[color:var(--info-text)]",
      },
    },
    defaultVariants: { variant: "default" },
  }
)

/** @param {import("react").ComponentProps<"span"> & import("class-variance-authority").VariantProps<typeof badgeVariants>} props */
function Badge({ className, variant, ...props }) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />
}

export { Badge }
