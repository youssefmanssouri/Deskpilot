import type { ReactNode } from 'react';
import type { PipOutfit } from '../lib/ipc';
import { usePipOutfit } from '../lib/pipOutfit';
import type { PipMood } from './pipRules';
import './CoPilot.css';

/** What each outfit adds on top of Pip's flying cap. */
const HATS: Record<PipOutfit, ReactNode> = {
  aviator: null,
  party: (
    <g>
      <path fill="#7a3ee0" d="M62 19 76 -12 92 18Z" />
      <path fill="none" stroke="#ffd05c" strokeWidth="3" d="M66 11 86 8M69 3 81 1" />
      <circle fill="#ffd05c" cx="76" cy="-11" r="5" />
    </g>
  ),
  captain: (
    <g>
      <path fill="#ffffff" d="M52 24Q54 6 76 6T100 22L99 27Q76 18 52 29Z" />
      <path fill="#17235c" d="M52 24Q76 14 100 22L100 29Q76 21 52 31Z" />
      <circle fill="#ffd05c" cx="78" cy="14" r="4" />
    </g>
  ),
  winter: (
    <g>
      <path fill="#d8332f" d="M53 28Q52 6 76 6T99 26Z" />
      <path fill="#ffffff" d="M51 24Q76 14 101 22L101 31Q76 23 51 33Z" />
      <circle fill="#ffffff" cx="76" cy="4" r="6" />
    </g>
  ),
  royal: (
    <path fill="#ffcf4d" stroke="#c98f12" strokeWidth="1.5" d="M57 20 54 -4 66 8 76 -8 86 8 98 -4 95 19Q76 12 57 20Z" />
  ),
  astronaut: <circle fill="rgb(207 232 255 / 0.32)" stroke="#ffffff" strokeWidth="5" cx="80" cy="37" r="33" />,
};

/** Pip, a penguin, and the plane, facing right. The face follows the mood. */
export function PipPlane({ mood, outfit }: { mood: PipMood; outfit?: PipOutfit }) {
  const worn = usePipOutfit();
  const asleep = mood === 'asleep';
  return (
    <svg className="pip-plane" viewBox="0 0 150 110" aria-hidden="true">
      {/* Scarf */}
      <path className="pip-scarf" d="M62 56 Q46 47 33 55 Q26 59 17 53 Q23 65 35 64 Q50 61 62 65 Z" />
      {/* Head */}
      <circle className="pip-head" cx="76" cy="39" r="24" />
      <path className="pip-cap" d="M53 33 A24 24 0 0 1 98 30 Q75 22 53 33 Z" />
      <path className="pip-strap" d="M53 40 H100" />
      <g className="pip-eyes">
        <circle className="pip-lens" cx="74" cy="41" r="9.5" />
        <circle className="pip-lens" cx="93" cy="41" r="8.5" />
        {asleep ? (
          <path className="pip-lid" d="M68 42 q6 5 12 0 M88 42 q5 5 10 0" />
        ) : (
          <g className="pip-pupils">
            <circle cx="77" cy="42" r="4.4" />
            <circle cx="95" cy="42" r="4" />
            <circle className="pip-glint" cx="78.5" cy="40" r="1.5" />
            <circle className="pip-glint" cx="96.3" cy="40" r="1.3" />
          </g>
        )}
      </g>
      <path className="pip-beak" d="M81 49 Q92 47 101 53 Q92 59 82 57 Z" />
      {HATS[outfit ?? worn]}
      {mood === 'hot' && (
        <g className="pip-sweat">
          <path d="M52 12 q-8 11 0 14 q8 -3 0 -14 Z" />
          <path d="M108 14 q-8 11 0 14 q8 -3 0 -14 Z" />
        </g>
      )}
      {/* Plane */}
      <path className="pip-body-dark" d="M24 66 L12 42 Q26 39 40 62 Z" />
      <path className="pip-body" d="M20 68 Q22 60 40 60 L112 58 Q130 60 130 75 Q130 91 108 92 L62 92 Q32 88 20 68 Z" />
      <path className="pip-stripe" d="M27 77 Q70 84 129 79 L128 84 Q72 90 34 82 Z" />
      <path className="pip-wing" d="M58 76 H98 Q104 80 97 84 H50 Q46 80 58 76 Z" />
      <path className="pip-gear" d="M72 92 L68 101 M100 92 L104 101" />
      <circle className="pip-wheel" cx="67" cy="103" r="5" />
      <circle className="pip-wheel" cx="105" cy="103" r="5" />
      <ellipse className="pip-prop" cx="135" cy="74" rx="3.5" ry="25" />
      <circle className="pip-nose" cx="133" cy="74" r="5.5" />
    </svg>
  );
}
