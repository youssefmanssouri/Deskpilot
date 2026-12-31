import { PipPlane } from '../components/PipPlane';
import { t } from '../lib/i18n';

export interface TourStep {
  title: string;
  detail: string;
  /** What to type for this step; none for the last one. */
  word?: string;
  /** Offers to start DeskPilot with Windows. */
  asksStartup?: boolean;
}

/** The welcome tour. `appName` is an app of this PC, so that the first try works. */
export function tourSteps(appName: string | undefined, startsWithWindows: boolean): TourStep[] {
  const app = appName?.toLowerCase() ?? t('notepad');
  const type = (word: string) => t('Now type “{0}”', word);
  return [
    {
      title: t('Hi, I’m Pip! Type “{0}”', app),
      detail: t('That’s how you open any app: a few letters, then Enter.'),
      word: app,
    },
    { title: type('12*7'), detail: t('I do sums and convert units too. Enter copies the answer.'), word: '12*7' },
    {
      title: type(t('left')),
      detail: t('Your window jumps to the left half of the screen. Try it, I’ll wait.'),
      word: t('left'),
    },
    {
      title: type(t('timer 10 min tea')),
      detail: t('I ring when the tea is ready. “remind me tomorrow at 9 to call mum” works as well.'),
      word: t('timer 10 min tea'),
    },
    startsWithWindows
      ? { title: t('You’re ready to fly'), detail: t('Press the shortcut whenever you need something.') }
      : {
          title: t('Shall I start with Windows?'),
          detail: t('Then the shortcut works as soon as you sign in. You can change this in Settings.'),
          asksStartup: true,
        },
  ];
}

interface TourPanelProps {
  steps: TourStep[];
  index: number;
  busy: boolean;
  onNext: () => void;
  onSkip: () => void;
  onStartWithWindows: () => void;
}

export function TourPanel({ steps, index, busy, onNext, onSkip, onStartWithWindows }: TourPanelProps) {
  const { title, detail, word, asksStartup } = steps[index];
  return (
    <div className="launcher-ask launcher-tour" role="group" aria-labelledby="launcher-tour-title" aria-describedby="launcher-tour-detail">
      <div className="launcher-ask-pip flying">
        <PipPlane mood="calm" />
      </div>
      <h2 id="launcher-tour-title" aria-live="polite">
        {title}
      </h2>
      <p id="launcher-tour-detail">{detail}</p>
      <div className="launcher-tour-dots" role="img" aria-label={t('Step {0} of {1}', index + 1, steps.length)}>
        {steps.map((step, i) => (
          <i key={step.title} className={i === index ? 'current' : i < index ? 'done' : undefined} />
        ))}
      </div>
      <div className="launcher-ask-buttons">
        {word ? (
          <>
            <button type="button" disabled={busy} onClick={onSkip}>
              {t('Skip the tour')}
            </button>
            <button type="button" className="primary" disabled={busy} onClick={onNext}>
              {t('Next')}
            </button>
          </>
        ) : asksStartup ? (
          <>
            <button type="button" disabled={busy} onClick={onSkip}>
              {t('Not now')}
            </button>
            <button type="button" className="primary" disabled={busy} onClick={onStartWithWindows}>
              {t('Start with Windows')}
            </button>
          </>
        ) : (
          <button type="button" className="primary" disabled={busy} onClick={onSkip}>
            {t('Done')}
          </button>
        )}
      </div>
    </div>
  );
}
