import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

/** Native modal dialog (focus trap, Esc and backdrop come free), animated in CSS. */
export function Dialog({
  open,
  onClose,
  label,
  variant,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  variant: "sheet" | "palette";
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-label={label}
      className={`dialog ${variant}`}
      onClose={onClose}
      onClick={(e) => {
        // Only the backdrop reports the dialog itself as the target.
        if (e.target === ref.current) onClose();
      }}
    >
      {children}
    </dialog>
  );
}

export function SheetHeader({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <div className="flex items-start justify-between gap-4 px-6 pt-6 pb-5">
      {children}
      <button type="button" className="btn btn-sm btn-icon shrink-0" aria-label="Close" onClick={onClose}>
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
