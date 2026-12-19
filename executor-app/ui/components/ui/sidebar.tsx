import { PanelLeft } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { cn } from "../../lib/utils.js";
import { Button } from "./button.js";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "./sheet.js";

const DESKTOP_QUERY = "(min-width: 1024px)";

function readIsMobile(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return !window.matchMedia(DESKTOP_QUERY).matches;
}

interface SidebarContextValue {
  open: boolean;
  setOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  openMobile: boolean;
  setOpenMobile: (open: boolean) => void;
  isMobile: boolean;
  toggleSidebar: () => void;
}

const SidebarContext = createContext<SidebarContextValue | null>(null);

export function useSidebar(): SidebarContextValue {
  const ctx = useContext(SidebarContext);
  if (!ctx) throw new Error("useSidebar must be used within a SidebarProvider");
  return ctx;
}

export function SidebarProvider({
  defaultOpen = true,
  openMobile: controlledOpenMobile,
  onOpenMobileChange,
  children,
}: {
  defaultOpen?: boolean;
  openMobile?: boolean;
  onOpenMobileChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [uncontrolledOpenMobile, setUncontrolledOpenMobile] = useState(false);
  const [isMobile, setIsMobile] = useState(readIsMobile);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(DESKTOP_QUERY);
    const update = () => setIsMobile(!media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const openMobile = controlledOpenMobile ?? uncontrolledOpenMobile;
  const setOpenMobile = useCallback(
    (next: boolean) => {
      if (onOpenMobileChange) onOpenMobileChange(next);
      else setUncontrolledOpenMobile(next);
    },
    [onOpenMobileChange],
  );

  const toggleSidebar = useCallback(() => {
    if (isMobile) setOpenMobile(!openMobile);
    else setOpen((prev) => !prev);
  }, [isMobile, openMobile, setOpenMobile]);

  const value = useMemo<SidebarContextValue>(
    () => ({ open, setOpen, openMobile, setOpenMobile, isMobile, toggleSidebar }),
    [open, openMobile, setOpenMobile, isMobile, toggleSidebar],
  );

  return <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider>;
}

export function Sidebar({
  className,
  children,
  ...props
}: ComponentProps<"aside">) {
  const { open, openMobile, setOpenMobile, isMobile } = useSidebar();

  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={(next) => setOpenMobile(next)}>
        <SheetContent className={cn("p-0", className)}>
          <SheetTitle className="sr-only">Folders</SheetTitle>
          <SheetDescription className="sr-only">Browse mailbox folders and labels</SheetDescription>
          <aside data-slot="sidebar" data-mobile="true" className="flex h-full w-full flex-col" {...props}>
            {children}
          </aside>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <div
      data-slot="sidebar-wrapper"
      data-state={open ? "expanded" : "collapsed"}
      aria-hidden={!open || undefined}
      className={cn(
        "relative hidden h-full shrink-0 overflow-hidden transition-[width] duration-200 ease-out lg:block",
        open ? "w-[248px] border-r border-sidebar-border" : "pointer-events-none invisible w-0 border-r-0",
      )}
    >
      <aside
        data-slot="sidebar"
        data-state={open ? "expanded" : "collapsed"}
        className={cn("flex h-full w-[248px] flex-col bg-sidebar text-sidebar-foreground", className)}
        {...props}
      >
        {children}
      </aside>
    </div>
  );
}

export function SidebarHeader({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="sidebar-header" className={cn("flex flex-col gap-2 px-3 pt-3.5 pb-2.5", className)} {...props} />;
}

export function SidebarContent({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-content"
      className={cn("mail-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-4", className)}
      {...props}
    />
  );
}

export function SidebarFooter({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-footer"
      className={cn("flex items-center justify-between border-t border-sidebar-border px-3 py-2", className)}
      {...props}
    />
  );
}

export function SidebarGroup({ className, ...props }: ComponentProps<"section">) {
  return <section data-slot="sidebar-group" className={cn("mb-3.5 last:mb-0", className)} {...props} />;
}

export function SidebarGroupLabel({ className, ...props }: ComponentProps<"h2">) {
  return (
    <h2
      data-slot="sidebar-group-label"
      className={cn("mb-1 px-2.5 text-[10.5px] font-semibold tracking-[0.1em] text-muted-foreground uppercase", className)}
      {...props}
    />
  );
}

export function SidebarGroupContent({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="sidebar-group-content" className={cn("w-full", className)} {...props} />;
}

export function SidebarMenu({ className, ...props }: ComponentProps<"ul">) {
  return <ul data-slot="sidebar-menu" className={cn("flex w-full flex-col gap-0.5", className)} {...props} />;
}

export function SidebarMenuItem({ className, ...props }: ComponentProps<"li">) {
  return <li data-slot="sidebar-menu-item" className={cn("group/menu-item relative", className)} {...props} />;
}

export function SidebarMenuButton({
  isActive = false,
  className,
  type = "button",
  ...props
}: ComponentProps<"button"> & {
  isActive?: boolean;
}) {
  return (
    <button
      data-slot="sidebar-menu-button"
      data-active={isActive ? "true" : undefined}
      type={type}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "relative flex w-full items-center gap-2 rounded-md py-1.5 pr-9 pl-2.5 text-left text-[13.5px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring/60 [&_svg]:size-4 [&_svg]:shrink-0",
        isActive
          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
          : "text-sidebar-foreground hover:bg-white/[0.045] hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function SidebarMenuBadge({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="sidebar-menu-badge"
      className={cn(
        "ml-auto shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10.5px] font-medium leading-none text-primary tabular-nums",
        className,
      )}
      {...props}
    />
  );
}

export function SidebarMenuAction({
  showOnHover = false,
  className,
  type = "button",
  ...props
}: ComponentProps<"button"> & { showOnHover?: boolean }) {
  return (
    <button
      data-slot="sidebar-menu-action"
      type={type}
      className={cn(
        "absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted-foreground transition-opacity hover:bg-white/[0.07] hover:text-primary focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sidebar-ring/60 focus-visible:outline-none",
        showOnHover
          ? "opacity-0 group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 [@media(hover:none)]:opacity-60"
          : "opacity-75 hover:opacity-100",
        className,
      )}
      {...props}
    />
  );
}

export function SidebarTrigger({
  className,
  onClick,
  ...props
}: ComponentProps<typeof Button>) {
  const { open, openMobile, isMobile, toggleSidebar } = useSidebar();
  const expanded = isMobile ? openMobile : open;

  return (
    <Button
      data-slot="sidebar-trigger"
      variant="ghost"
      size="icon-sm"
      aria-label="Toggle sidebar"
      aria-expanded={expanded}
      onClick={(event) => {
        onClick?.(event);
        toggleSidebar();
      }}
      className={cn("text-muted-foreground hover:text-foreground", className)}
      {...props}
    >
      <PanelLeft className="size-4" aria-hidden="true" />
    </Button>
  );
}
