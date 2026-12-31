import { useState } from 'react';
import { applyAppearance } from '../lib/appearance';
import { t } from '../lib/i18n';
import { deskpilotApi, IpcError, type PipOutfit } from '../lib/ipc';
import { usePipOutfit } from '../lib/pipOutfit';
import { Dialog } from './Dialog';
import { PipPlane } from './PipPlane';
import { OUTFITS } from './pipRules';

/** Pip's wardrobe: opening apps from DeskPilot unlocks more to wear. */
export function PipOutfits({ flights, onClose }: { flights: number; onClose: () => void }) {
  const worn = usePipOutfit();
  const [error, setError] = useState<string | null>(null);
  const wear = async (outfit: PipOutfit) => {
    setError(null);
    try {
      applyAppearance(await deskpilotApi.setPipOutfit(outfit));
    } catch (err) {
      setError(IpcError.fromResponse(err).message);
    }
  };
  return (
    <Dialog title={t('Dress Pip')} onClose={onClose}>
      <div className="outfits" role="radiogroup" aria-label={t('Dress Pip')}>
        {OUTFITS.map(({ id, name, flights: needed }) => {
          const left = needed - flights;
          const isWorn = id === worn;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={isWorn}
              className="outfit"
              disabled={left > 0 && !isWorn}
              onClick={() => void wear(id)}
            >
              <PipPlane mood="calm" outfit={id} />
              <strong>{t(name)}</strong>
              <span>
                {isWorn
                  ? t('Wearing now')
                  : left <= 0
                    ? t('Yours')
                    : left === 1
                      ? t('1 flight to go')
                      : t('{0} flights to go', left)}
              </span>
            </button>
          );
        })}
      </div>
      {error && (
        <p className="dialog-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
