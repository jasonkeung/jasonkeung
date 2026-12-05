import { Button as ButtonPrimitive } from "@ui-sdk/react/button"
import { cva } from "class-variance-authority"

import { cn } from "./utils.js"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[var(--radius-md)] text-sm font-medium outline-none transition-[background-color,border-color,color,transform,scale,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-standard)] not-disabled:not-data-disabled:active:scale-[0.98] motion-reduce:transition-none motion-reduce:not-disabled:not-data-disabled:active:scale-100 data-disabled:opacity-50 data-pending:cursor-wait focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring aria-invalid:ring-destructive/20 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-[var(--shadow-xs)] [@media(hover:hover)]:hover:bg-[var(--surface-strong-hover,var(--primary))]",
        destructive:
          "bg-destructive text-[color:var(--text-inverse,#fff)] shadow-[var(--shadow-xs)] [@media(hover:hover)]:hover:bg-[var(--danger-hover,var(--destructive))]",
        outline:
          "border border-input bg-card text-card-foreground shadow-[var(--shadow-xs)] [@media(hover:hover)]:hover:bg-muted",
        secondary:
          "bg-secondary text-secondary-foreground shadow-[var(--shadow-xs)] [@media(hover:hover)]:hover:bg-card",
        ghost:
          "[@media(hover:hover)]:hover:bg-muted [@media(hover:hover)]:hover:text-accent-foreground",
        link: "text-primary underline-offset-4 [@media(hover:hover)]:hover:underline",
      },
      size: {
        default: "min-h-11 px-4 py-2 has-[>svg]:px-3",
        sm: "min-h-11 gap-1.5 px-3 has-[>svg]:px-2.5",
        lg: "min-h-11 px-6 has-[>svg]:px-4",
        icon: "size-11 min-h-11 min-w-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

/** @param {import("react").ComponentProps<typeof ButtonPrimitive> & import("class-variance-authority").VariantProps<typeof buttonVariants>} props */
function Button({ className, variant, size, ...props }) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}

export { Button, buttonVariants }
