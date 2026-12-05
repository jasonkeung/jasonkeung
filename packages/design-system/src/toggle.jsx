import { Toggle as TogglePrimitive } from "@ui-sdk/react/toggle"
import { cva } from "class-variance-authority"

import { cn } from "./utils.js"

const toggleVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-[var(--radius-md)] text-sm font-medium outline-none transition-[background-color,border-color,color,scale,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-standard)] [@media(hover:hover)]:not-data-pressed:hover:bg-muted [@media(hover:hover)]:data-pressed:hover:bg-[var(--surface-strong-hover,var(--primary))] not-disabled:not-data-disabled:active:scale-[0.98] motion-reduce:transition-none motion-reduce:not-disabled:not-data-disabled:active:scale-100 focus-visible:ring-2 focus-visible:ring-ring data-disabled:opacity-50 data-pressed:bg-primary data-pressed:text-primary-foreground data-pressed:border-primary [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: { default: "bg-transparent", outline: "border border-input bg-transparent" },
      size: { default: "min-h-11 min-w-11 px-3", sm: "min-h-11 min-w-11 px-2", lg: "min-h-11 min-w-11 px-4" },
    },
    defaultVariants: { variant: "default", size: "default" },
  }
)

/** @param {import("react").ComponentProps<typeof TogglePrimitive> & import("class-variance-authority").VariantProps<typeof toggleVariants>} props */
function Toggle({ className, variant, size, ...props }) {
  return (
    <TogglePrimitive
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size }), className)}
      {...props}
    />
  )
}

export { Toggle, toggleVariants }
