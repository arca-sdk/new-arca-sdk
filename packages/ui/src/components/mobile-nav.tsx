"use client"

import * as React from "react"

import { cn } from "../lib/utils.ts"
import { Button } from "./button.tsx"
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
} from "./popover.tsx"

/**
 * The navigation of a phone: a "Menú" button that opens the links over the
 * whole page below the title bar, for the title bars whose row of links does
 * not fit a narrow viewport. The app hides it (`className="lg:hidden"`) from
 * the width where the row fits. Ported from the menu of ui.shadcn.com; it
 * expects to sit at the start of a header padded `px-4 py-4` with a bottom
 * border, which the offsets of the popover undo.
 */
function MobileNav({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  const [open, setOpen] = React.useState(false)
  const barClassName =
    "absolute left-0 block h-0.5 w-4 bg-foreground transition-all duration-100"

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            className={cn(
              "h-8 touch-manipulation items-center justify-start gap-2.5 p-0! hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0 active:bg-transparent aria-expanded:bg-transparent dark:hover:bg-transparent",
              className
            )}
          />
        }
      >
        <div className="relative flex h-8 w-4 items-center justify-center">
          <div className="relative size-4">
            <span
              className={cn(
                barClassName,
                open ? "top-[0.4rem] -rotate-45" : "top-1"
              )}
            />
            <span
              className={cn(
                barClassName,
                open ? "top-[0.4rem] rotate-45" : "top-2.5"
              )}
            />
          </div>
        </div>
        <span className="flex h-8 items-center text-lg leading-none font-medium">
          Menú
        </span>
      </PopoverTrigger>
      <PopoverContent
        className={cn(
          "h-(--available-height) w-(--available-width) overflow-y-auto overscroll-contain rounded-none bg-background/90 p-0 shadow-none ring-0 backdrop-blur duration-100 data-open:animate-none!",
          className
        )}
        align="start"
        side="bottom"
        alignOffset={-16}
        sideOffset={17}
        collisionPadding={0}
      >
        <nav className="flex flex-col gap-12 px-4 py-6">{children}</nav>
      </PopoverContent>
    </Popover>
  )
}

/** A titled block of links (or of anything else) inside the menu. */
function MobileNavGroup({
  label,
  className,
  children,
}: {
  label?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <div data-slot="mobile-nav-group" className="flex flex-col gap-4">
      {label && (
        <div className="text-sm font-medium text-muted-foreground">{label}</div>
      )}
      <div className={cn("flex flex-col gap-3", className)}>{children}</div>
    </div>
  )
}

/**
 * A link of the menu. Pass the router's `Link` as `render`
 * (`render={<Link to="/settings" />}`) so it stays a real anchor; clicking it
 * closes the menu.
 */
function MobileNavLink({
  className,
  ...props
}: React.ComponentProps<typeof PopoverClose>) {
  return (
    <PopoverClose
      data-slot="mobile-nav-link"
      nativeButton={false}
      className={cn(
        "flex items-center gap-2 text-2xl font-medium outline-none focus-visible:underline",
        className
      )}
      {...props}
    />
  )
}

export { MobileNav, MobileNavGroup, MobileNavLink }
