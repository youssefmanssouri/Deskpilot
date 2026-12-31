import { useEffect, useRef } from 'react';
import { PipPlane } from '../components/PipPlane';

interface AskButton {
  label: string;
  onClick: () => void;
}

interface AskPanelProps {
  title: string;
  detail: string;
  points?: string[];
  /** The highlighted button, which should be the safe or expected answer. */
  primary: AskButton;
  secondary: AskButton;
  /** Asks before something risky: takes the keyboard, starts on the primary button. */
  onCancel?: () => void;
  busy?: boolean;
}

/** A question from Pip, shown in the launcher in place of the results. */
export function AskPanel({ title, detail, points, primary, secondary, onCancel, busy }: AskPanelProps) {
  const primaryRef = useRef<HTMLButtonElement>(null);
  const secondaryRef = useRef<HTMLButtonElement>(null);
  const isConfirmation = onCancel !== undefined;

  useEffect(() => {
    if (isConfirmation) primaryRef.current?.focus();
  }, [isConfirmation]);

  const onKeyDown: React.KeyboardEventHandler = (e) => {
    if (!onCancel) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    } else if (e.key === 'Tab' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      // Only the two buttons can be reached while the question is open.
      e.preventDefault();
      const next = document.activeElement === primaryRef.current ? secondaryRef : primaryRef;
      next.current?.focus();
    }
  };

  return (
    <div
      className="launcher-ask"
      role={isConfirmation ? 'alertdialog' : 'group'}
      aria-labelledby="launcher-ask-title"
      aria-describedby="launcher-ask-detail"
      onKeyDown={onKeyDown}
    >
      <div className={`launcher-ask-pip ${isConfirmation ? 'asleep' : ''}`}>
        <PipPlane mood={isConfirmation ? 'asleep' : 'calm'} />
      </div>
      <h2 id="launcher-ask-title">{title}</h2>
      <p id="launcher-ask-detail">{detail}</p>
      {points && (
        <ul>
          {points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      )}
      <div className="launcher-ask-buttons">
        <button ref={primaryRef} type="button" className="primary" disabled={busy} onClick={primary.onClick}>
          {primary.label}
        </button>
        <button ref={secondaryRef} type="button" disabled={busy} onClick={secondary.onClick}>
          {secondary.label}
        </button>
      </div>
    </div>
  );
}
