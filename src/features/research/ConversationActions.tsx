import { type ReactNode, useState, useCallback } from 'react';
import { Ellipsis } from 'lucide-react';
import { usePopover } from '../../components/usePopover';

export default function ConversationActions({
  compact,
  children,
}: {
  compact: boolean;
  children: ReactNode;
}) {
  if (!compact) return <>{children}</>;
  return <ActionMenu>{children}</ActionMenu>;
}

function ActionMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { anchor, popup } = usePopover(open, close);
  return (
    <div ref={anchor} className="ca-more-actions">
      <button
        type="button"
        className="ca-icon"
        aria-label="更多会话操作"
        title="更多会话操作"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Ellipsis size={18} />
      </button>
      {open && (
        <div
          popover="manual"
          ref={popup}
          className="ca-action-menu"
          role="group"
          aria-label="会话操作"
          onClick={(e) => {
            if (e.target instanceof Element && e.target.closest('button:not(:disabled)')) {
              anchor.current?.querySelector('button')?.focus();
              close();
            }
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
