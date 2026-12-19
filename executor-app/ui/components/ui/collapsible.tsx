import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible";
import { isValidElement, type ComponentProps, type ReactElement } from "react";
import { cn } from "../../lib/utils.js";

export function Collapsible(props: ComponentProps<typeof CollapsiblePrimitive.Root>) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />;
}

export function CollapsibleTrigger({
  asChild = false,
  children,
  ...props
}: ComponentProps<typeof CollapsiblePrimitive.Trigger> & { asChild?: boolean }) {
  if (asChild && isValidElement(children)) {
    return (
      <CollapsiblePrimitive.Trigger
        data-slot="collapsible-trigger"
        render={children as ReactElement<Record<string, unknown>>}
        {...props}
      />
    );
  }
  return (
    <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props}>
      {children}
    </CollapsiblePrimitive.Trigger>
  );
}

export function CollapsibleContent({ className, ...props }: ComponentProps<typeof CollapsiblePrimitive.Panel>) {
  return (
    <CollapsiblePrimitive.Panel
      data-slot="collapsible-content"
      className={cn("ui-collapsible-content overflow-hidden", className)}
      {...props}
    />
  );
}
