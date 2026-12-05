import * as Primitive from "@ui-sdk/react/tabs"
import { cva } from "class-variance-authority"

import { cn } from "./utils.js"

const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center rounded-[var(--radius-lg)] p-1 text-muted-foreground data-[orientation=vertical]:flex-col data-[orientation=vertical]:items-stretch",
  {
    variants: { variant: { default: "bg-muted", line: "gap-1 rounded-none bg-transparent" } },
    defaultVariants: { variant: "default" },
  }
)

function Tabs({ className, ...props }) {
  return (
    <Primitive.Tabs
      data-slot="tabs"
      className={cn("flex gap-2 data-[orientation=horizontal]:flex-col", className)}
      {...props}
    />
  )
}

function TabsList({ className, variant = "default", ...props }) {
  return (
    <Primitive.TabsList
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  )
}

/** @param {import("react").ComponentProps<typeof Primitive.TabsTab>} props */
function TabsTrigger({ className, ...props }) {
  return (
    <Primitive.TabsTab
      data-slot="tabs-tab"
      className={cn(
        "relative inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-[var(--radius-md)] px-3 text-sm font-medium whitespace-nowrap text-muted-foreground outline-none transition-[background-color,color,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-standard)] [@media(hover:hover)]:hover:text-foreground motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring data-disabled:opacity-50 data-selected:bg-card data-selected:text-foreground data-selected:shadow-[var(--shadow-xs)]",
        "group-data-[variant=line]/tabs-list:data-selected:bg-transparent group-data-[variant=line]/tabs-list:data-selected:shadow-none group-data-[variant=line]/tabs-list:data-selected:after:absolute group-data-[variant=line]/tabs-list:data-selected:after:bg-current group-data-[variant=line]/tabs-list:data-selected:data-[orientation=horizontal]:after:inset-x-0 group-data-[variant=line]/tabs-list:data-selected:data-[orientation=horizontal]:after:bottom-0 group-data-[variant=line]/tabs-list:data-selected:data-[orientation=horizontal]:after:h-0.5 group-data-[variant=line]/tabs-list:data-selected:data-[orientation=vertical]:after:inset-y-0 group-data-[variant=line]/tabs-list:data-selected:data-[orientation=vertical]:after:end-0 group-data-[variant=line]/tabs-list:data-selected:data-[orientation=vertical]:after:w-0.5",
        className
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }) {
  return (
    <Primitive.TabsPanel
      data-slot="tabs-panel"
      className={cn("min-w-0 flex-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
