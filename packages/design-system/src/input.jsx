import { Input as InputPrimitive } from "@ui-sdk/react/input"

import { cn } from "./utils.js"

/** @param {import("react").ComponentProps<typeof InputPrimitive>} props */
function Input({
  className,
  type,
  ...props
}) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "flex min-h-11 px-3 py-1 min-w-0 w-full rounded-[var(--radius-md)] border border-input bg-card text-base shadow-[var(--shadow-xs)] outline-none placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground",
        "transition-[border-color,box-shadow,background-color] duration-[var(--duration-fast)] ease-[var(--ease-standard)] motion-reduce:transition-none",
        "focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-[color:var(--danger-text,var(--destructive))]",
        "file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground",
        className
      )}
      {...props} />
  );
}

export { Input }
