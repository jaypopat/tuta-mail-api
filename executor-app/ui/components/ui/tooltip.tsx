import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { isValidElement, type ComponentProps, type ReactElement } from "react";
import { cn } from "../../lib/utils.js";

export function TooltipProvider({
  delayDuration = 250,
  delay,
  ...props
}: Omit<ComponentProps<typeof TooltipPrimitive.Provider>, "delay"> & {
  delay?: number;
  delayDuration?: number;
}) {
  return <TooltipPrimitive.Provider delay={delay ?? delayDuration} {...props} />;
}

export function Tooltip(props: ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root {...props} />;
}

export function TooltipTrigger({
  asChild = false,
  children,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Trigger> & { asChild?: boolean }) {
  if (asChild && isValidElement(children)) {
    return (
      <TooltipPrimitive.Trigger
        data-slot="tooltip-trigger"
        render={children as ReactElement<Record<string, unknown>>}
        {...props}
      />
    );
  }
  return (
    <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props}>
      {children}
    </TooltipPrimitive.Trigger>
  );
}

export function TooltipContent({
  className,
  side = "top",
  sideOffset = 6,
  children,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Popup> & {
  side?: ComponentProps<typeof TooltipPrimitive.Positioner>["side"];
  sideOffset?: number;
}) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner side={side} sideOffset={sideOffset} className="z-50">
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          className={cn(
            "ui-tooltip-content flex items-center gap-1.5 rounded-md border border-white/10 bg-[#1c1c24] px-2.5 py-1 text-[11.5px] font-medium text-foreground shadow-lg select-none",
            className,
          )}
          {...props}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}
