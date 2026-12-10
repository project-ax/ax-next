import { useRef, useState, type ReactNode } from 'react';
import { ListRow } from '@project-ax/ui';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';

/**
 * A `ListRow` whose click opens a Sheet with the row's details and actions. It renders the row (an `li`, so put it
 * inside a `List`) and the portaled Sheet. `meta` is one muted line, `description` up to two clamped lines,
 * `trailing` static badges or controls that must not open the sheet.
 */
export function SheetRow({ title, meta, description, trailing, sheetDescription, children }: {
  title: string;
  meta?: ReactNode;
  description?: string;
  trailing?: ReactNode;
  sheetDescription?: ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  // The row's own button, kept from the click: Safari does not focus a clicked button, so the sheet's "previously
  // focused element" would be <body>. If the row is gone by the time the sheet closes, the sheet's default applies.
  const opener = useRef<HTMLElement | null>(null);
  return <>
    <ListRow
      title={title}
      {...(meta ? { meta } : {})}
      {...(description ? { description } : {})}
      {...(trailing ? { trailing } : {})}
      onOpen={(event) => { opener.current = event.currentTarget; setOpen(true); }}
    />
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        className="w-full overflow-y-auto sm:max-w-[424px]"
        onCloseAutoFocus={(event) => {
          const el = opener.current;
          if (el?.isConnected) {
            event.preventDefault();
            el.focus();
          }
        }}
      >
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription asChild><div>{sheetDescription || description || meta || 'Manage this setting.'}</div></SheetDescription>
        </SheetHeader>
        <div className="mt-6 flex flex-col gap-4">{typeof children === 'function' ? children(() => setOpen(false)) : children}</div>
      </SheetContent>
    </Sheet>
  </>;
}
