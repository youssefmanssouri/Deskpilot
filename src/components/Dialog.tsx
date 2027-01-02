import { useEffect, useRef, type ReactNode } from 'react';
import { t } from '../lib/i18n';
import './Dialog.css';

interface DialogProps {
  title: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}

/** A window over the app. The browser keeps the keyboard inside it and closes it with Esc. */
export function Dialog({ title, onClose, className = '', children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog?.showModal) dialog?.setAttribute('open', '');
    else if (!dialog.open) dialog.showModal();
    // showModal chooses the first button, which is Close.
    dialog?.querySelector<HTMLElement>('[data-first]')?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog ${className}`.trim()}
      aria-label={title}
      onClose={onClose}
      // The dialog itself is only what is around its content.
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="dialog-body">
        <header>
          <h2>{title}</h2>
          <button type="button" className="dialog-close" aria-label={t('Close')} onClick={onClose}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
