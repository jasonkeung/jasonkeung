import * as Primitive from "@ui-sdk/react/segmented-control"

import { cn } from "./utils.js"

/** @param {import("react").ComponentProps<typeof Primitive.SegmentedControl>} props */
function SegmentedControl({ className, ...props }) {
  return (
    <Primitive.SegmentedControl
      data-slot="segmented-control"
      className={cn(
        "inline-flex w-fit gap-1 rounded-full bg-muted p-1 data-[orientation=vertical]:flex-col data-[orientation=vertical]:rounded-xl",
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
        "inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-4 text-sm font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:bg-background data-checked:text-foreground data-checked:shadow-xs data-disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
}

export { SegmentedControl, SegmentedControlItem }
