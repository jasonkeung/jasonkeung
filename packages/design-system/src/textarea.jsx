import { Textarea as TextareaPrimitive } from "@ui-sdk/react/textarea"
import { cn } from "./utils.js"

/** @param {import("react").ComponentProps<typeof TextareaPrimitive>} props */
function Textarea({
  className,
  ...props
}) {
  return (
    <TextareaPrimitive
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 px-3 py-2 min-w-0 w-full rounded-[var(--radius-md)] border border-input bg-card text-base shadow-[var(--shadow-xs)] outline-none placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground",
        "transition-[border-color,box-shadow,background-color] duration-[var(--duration-fast)] ease-[var(--ease-standard)] motion-reduce:transition-none",
        "focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-[color:var(--danger-text,var(--destructive))]",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
