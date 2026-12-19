import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.js";

export function Kbd({ className, ...props }: ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded border border-white/10 bg-white/[0.04] px-1.5 font-mono text-[10.5px] font-medium text-muted-foreground select-none",
        className,
      )}
      {...props}
    />
  );
}
