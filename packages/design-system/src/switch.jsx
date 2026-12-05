import { Switch as SwitchPrimitive, SwitchThumb } from "@ui-sdk/react/switch"

import { cn } from "./utils.js"

function Switch({ className, ...props }) {
  return (
    <SwitchPrimitive
      data-slot="switch"
      className={cn(
        "peer inline-flex h-6 w-11 shrink-0 items-center rounded-[var(--radius-pill)] border border-transparent bg-input outline-none transition-[background-color,border-color,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-standard)] motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring data-checked:bg-primary data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-[color:var(--danger-text,var(--destructive))]",
        className
      )}
      {...props}
    >
      <SwitchThumb
        data-slot="switch-thumb"
        className="pointer-events-none ms-0.5 size-4.5 rounded-[var(--radius-pill)] bg-background shadow-[var(--shadow-xs)] transition-[translate] duration-[var(--duration-fast)] ease-[var(--ease-standard)] motion-reduce:transition-none data-checked:translate-x-5 rtl:data-checked:-translate-x-5"
      />
    </SwitchPrimitive>
  )
}

export { Switch }
