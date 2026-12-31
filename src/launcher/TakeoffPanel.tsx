import { useEffect, useRef, useState } from 'react';
import { AppIcon } from '../components/AppIcon';
import { PipPlane } from '../components/PipPlane';
import { deskpilotApi, IpcError, type WorkspaceDto } from '../lib/ipc';
import { t, translateMessage } from '../lib/i18n';
import { GlyphTile } from './GlyphTile';
import { workspaceItemName } from './quickRows';

type Step = 'next' | 'opening' | 'open' | 'already' | { error: string };

/** Lets Windows show one app before the next one starts. */
const PAUSE_MS = 350;
/** Time to see that everything is open. */
const LANDED_MS = 900;
const FOLDER_ICON = 'M3 6h6l2 2h10v11H3z';

interface TakeoffPanelProps {
  workspace: WorkspaceDto;
  /** Everything is open. Not called when something failed, so that can be read. */
  onLanded: () => void;
  /** The user stops, or closes the panel once it is done. */
  onStop: () => void;
}

/** Opens the parts of a workspace one after the other. Closing it leaves out the rest. */
export function TakeoffPanel({ workspace, onLanded, onStop }: TakeoffPanelProps) {
  const [steps, setSteps] = useState<Step[]>(() => workspace.items.map(() => 'next'));
  const landedRef = useRef(onLanded);
  landedRef.current = onLanded;
  const isDone = steps.every((s) => s !== 'next' && s !== 'opening');
  const failed = steps.some((s) => typeof s === 'object');

  useEffect(() => {
    let active = true;
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const show = (index: number, step: Step) => active && setSteps((old) => old.map((s, i) => (i === index ? step : s)));
    void (async () => {
      // Also keeps React's double start in development from opening anything twice.
      await wait(0);
      let allOpen = true;
      for (let index = 0; index < workspace.items.length && active; index++) {
        show(index, 'opening');
        try {
          show(index, (await deskpilotApi.openWorkspaceItem(workspace.id, index)) ? 'already' : 'open');
        } catch (err) {
          allOpen = false;
          show(index, { error: IpcError.fromResponse(err).message });
        }
        await wait(PAUSE_MS);
      }
      if (allOpen) await wait(LANDED_MS);
      if (active && allOpen) landedRef.current();
    })();
    return () => {
      active = false;
    };
  }, [workspace]);

  const stepText = (step: Step): string => {
    if (typeof step === 'object') return translateMessage(step.error);
    if (step === 'open') return `✓ ${t('Now open')}`;
    if (step === 'already') return `✓ ${t('Already open')}`;
    return step === 'opening' ? t('Opening…') : t('Next');
  };

  return (
    <div className="launcher-ask launcher-takeoff" role="status">
      <div className={`launcher-ask-pip ${isDone ? '' : 'flying'}`}>
        <PipPlane mood="takeoff" />
      </div>
      <h2>
        {failed && isDone
          ? t('Some things didn’t open')
          : isDone
            ? t('{0} is in the air', workspace.name)
            : t('{0} is taking off', workspace.name)}
      </h2>
      <ol>
        {workspace.items.map((item, index) => {
          const step = steps[index];
          return (
            <li key={item.id}>
              {item.kind === 'app' ? (
                <AppIcon applicationId={item.id} displayName={item.name} className="launcher-tile" />
              ) : (
                <GlyphTile path={FOLDER_ICON} />
              )}
              <span className="launcher-item-name">{workspaceItemName(item)}</span>
              <span data-step={typeof step === 'object' ? 'error' : step}>{stepText(step)}</span>
            </li>
          );
        })}
      </ol>
      <div className="launcher-ask-buttons">
        <button type="button" onClick={onStop}>
          {isDone ? t('Close') : t('Stop')}
        </button>
      </div>
    </div>
  );
}
