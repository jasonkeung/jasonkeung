import * as Primitive from "@ui-sdk/react/segmented-control"

import { cn } from "./utils.js"

/** @param {import("react").ComponentProps<typeof Primitive.SegmentedControl>} props */
function SegmentedControl({ className, ...props }) {
  return (
    <Primitive.SegmentedControl
      data-slot="segmented-control"
      className={cn(
        "inline-flex w-fit gap-1 rounded-[var(--radius-lg)] border border-border/70 bg-muted p-1 data-[orientation=vertical]:flex-col",
        className
      )}
      {...props}
    />
  )
}

/** @param {import("react").ComponentProps<typeof Primitive.SegmentedControlItem>} props */
function SegmentedControlItem({ className, ...props }) {
  return (
    <Primitive.SegmentedControlItem
      data-slot="segmented-control-item"
      className={cn(
        "inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--radius-md)] px-4 text-sm font-medium text-muted-foreground outline-none transition-[background-color,color,scale,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-standard)] [@media(hover:hover)]:hover:text-foreground not-disabled:not-data-disabled:active:scale-[0.98] motion-reduce:transition-none motion-reduce:not-disabled:not-data-disabled:active:scale-100 focus-visible:ring-2 focus-visible:ring-ring data-checked:bg-card data-checked:text-foreground data-checked:shadow-[var(--shadow-xs)] data-disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
}

export { SegmentedControl, SegmentedControlItem }
