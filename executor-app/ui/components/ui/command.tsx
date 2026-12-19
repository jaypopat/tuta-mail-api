import { Autocomplete } from "@base-ui/react/autocomplete";
import { Search } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../../lib/utils.js";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./dialog.js";

export function CommandDialog({
  title = "Command palette",
  description = "Search folders, cached messages, or run a command.",
  children,
  className,
  ...props
}: ComponentProps<typeof Dialog> & {
  title?: string;
  description?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        showCloseButton={false}
        className={cn("top-[18%] max-w-lg translate-y-0 overflow-hidden bg-popover/95 p-0 backdrop-blur-xl", className)}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div
          data-slot="command"
          className="flex h-full w-full flex-col overflow-hidden rounded-xl bg-popover text-popover-foreground"
        >
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export const CommandRoot = Autocomplete.Root;
export const CommandCollection = Autocomplete.Collection;

export function CommandInput({ className, ...props }: ComponentProps<typeof Autocomplete.Input>) {
  return (
    <div data-slot="command-input-wrapper" className="flex items-center gap-2.5 border-b border-border px-3.5">
      <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <Autocomplete.Input
        data-slot="command-input"
        className={cn(
          "flex h-11 w-full bg-transparent text-[13.5px] text-foreground placeholder:text-muted-foreground focus:outline-none disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        {...props}
      />
    </div>
  );
}

export function CommandList({ className, ...props }: ComponentProps<typeof Autocomplete.List>) {
  return (
    <Autocomplete.List
      data-slot="command-list"
      className={cn("mail-scroll max-h-[360px] overflow-x-hidden overflow-y-auto py-1.5", className)}
      {...props}
    />
  );
}

export function CommandEmpty({ className, ...props }: ComponentProps<typeof Autocomplete.Empty>) {
  return (
    <Autocomplete.Empty
      data-slot="command-empty"
      className={cn("px-4 py-8 text-center text-[13px] text-muted-foreground empty:hidden", className)}
      {...props}
    />
  );
}

export function CommandGroup({ className, ...props }: ComponentProps<typeof Autocomplete.Group>) {
  return (
    <Autocomplete.Group
      data-slot="command-group"
      className={cn("overflow-hidden px-1.5 py-1 text-foreground", className)}
      {...props}
    />
  );
}

export function CommandGroupLabel({ className, ...props }: ComponentProps<typeof Autocomplete.GroupLabel>) {
  return (
    <Autocomplete.GroupLabel
      data-slot="command-group-label"
      className={cn(
        "px-2.5 py-1.5 text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground uppercase",
        className,
      )}
      {...props}
    />
  );
}

export function CommandSeparator({ className, ...props }: ComponentProps<typeof Autocomplete.Separator>) {
  return <Autocomplete.Separator data-slot="command-separator" className={cn("-mx-1 my-1 h-px bg-border", className)} {...props} />;
}

export function CommandItem({ className, ...props }: ComponentProps<typeof Autocomplete.Item>) {
  return (
    <Autocomplete.Item
      data-slot="command-item"
      className={cn(
        "relative flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-foreground outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground data-[highlighted]:[&_svg]:text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function CommandShortcut({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn("ml-auto flex items-center gap-1 text-[11px] tracking-wide text-muted-foreground", className)}
      {...props}
    />
  );
}
