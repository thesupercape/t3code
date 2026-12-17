/* oxlint-disable t3code/no-untranslated-copy -- Christine's private triage item More menu (Finding 10) */
import { useEffect, useRef, useState } from "react";
import { ArrowUpRightIcon, CheckIcon, Clock3Icon, EllipsisIcon } from "lucide-react";
import { Button } from "../ui/button";

export interface TriageMoreMenuProps {
  readonly itemName: string;
  readonly disabled?: boolean;
  readonly canNotNeeded: boolean;
  readonly canWaiting: boolean;
  readonly canOpenChat: boolean;
  readonly onNotNeeded: () => void;
  readonly onWaitingOnClient: () => void;
  readonly onOpenChat: () => void;
}

export function TriageMoreMenu({
  itemName,
  disabled = false,
  canNotNeeded,
  canWaiting,
  canOpenChat,
  onNotNeeded,
  onWaitingOnClient,
  onOpenChat,
}: TriageMoreMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close the item menu on outside pointer click or Escape.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  if (!canNotNeeded && !canWaiting && !canOpenChat) return null;

  return (
    <div ref={rootRef} className="relative inline-flex" data-triage-more-menu="">
      <Button
        size="xs"
        variant="ghost-muted"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More actions for ${itemName}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <EllipsisIcon className="size-3.5" aria-hidden />
        <span>More</span>
      </Button>
      {open && (
        <div
          role="menu"
          aria-label={`More actions for ${itemName}`}
          className="absolute right-0 top-full z-30 mt-1 grid min-w-44 gap-0.5 rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-lg"
        >
          {canNotNeeded && (
            <button
              type="button"
              role="menuitem"
              disabled={disabled}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left font-medium hover:bg-accent disabled:opacity-50"
              onClick={() => {
                setOpen(false);
                onNotNeeded();
              }}
            >
              <CheckIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <span>Not needed</span>
            </button>
          )}
          {canWaiting && (
            <button
              type="button"
              role="menuitem"
              disabled={disabled}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left font-medium hover:bg-accent disabled:opacity-50"
              onClick={() => {
                setOpen(false);
                onWaitingOnClient();
              }}
            >
              <Clock3Icon className="size-3.5 text-muted-foreground" aria-hidden />
              <span>Waiting on client</span>
            </button>
          )}
          {canOpenChat && (
            <button
              type="button"
              role="menuitem"
              disabled={disabled}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left font-medium hover:bg-accent disabled:opacity-50"
              onClick={() => {
                setOpen(false);
                onOpenChat();
              }}
            >
              <ArrowUpRightIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <span>Open chat</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
