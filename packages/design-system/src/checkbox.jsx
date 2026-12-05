import { Checkbox as CheckboxPrimitive, CheckboxIndicator } from "@ui-sdk/react/checkbox"
import { Check, Minus } from "lucide-react"

import { cn } from "./utils.js"

function Checkbox({ className, ...props }) {
  return (
    <CheckboxPrimitive
      data-slot="checkbox"
      className={cn(
        "peer inline-flex size-4 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-input bg-card text-primary-foreground outline-none transition-[background-color,border-color,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-standard)] motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring data-disabled:cursor-not-allowed data-disabled:opacity-50 data-checked:border-primary data-checked:bg-primary data-indeterminate:border-primary data-indeterminate:bg-primary aria-invalid:border-[color:var(--danger-text,var(--destructive))]",
        className
      )}
      {...props}
    >
      <CheckboxIndicator data-slot="checkbox-indicator" className="group grid place-items-center">
        <Check aria-hidden="true" className="size-3.5 group-data-indeterminate:hidden" />
        <Minus aria-hidden="true" className="hidden size-3.5 group-data-indeterminate:block" />
      </CheckboxIndicator>
    </CheckboxPrimitive>
  )
}

export { Checkbox }
