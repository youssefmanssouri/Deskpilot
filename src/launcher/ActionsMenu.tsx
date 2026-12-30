import { t } from '../lib/i18n';
import { Glyph } from './GlyphTile';

export interface MenuAction {
  id: string;
  label: string;
  icon: string;
  /** Keys that do the same without the menu. */
  keys?: string[];
  run: () => void;
}

interface ActionsMenuProps {
  /** Name of the selected result. */
  title: string;
  actions: MenuAction[];
  activeIndex: number;
  onMove: (index: number) => void;
}

/** What can be done with the selected result. The search field keeps the keyboard. */
export function ActionsMenu({ title, actions, activeIndex, onMove }: ActionsMenuProps) {
  return (
    <div className="launcher-menu">
      <div className="launcher-menu-title">{title}</div>
      <ul id="launcher-menu" role="listbox" aria-label={t('Actions for {0}', title)}>
        {actions.map((action, index) => (
          <li
            key={action.id}
            id={`launcher-menu-${index}`}
            role="option"
            aria-selected={index === activeIndex}
            className={index === activeIndex ? 'selected' : ''}
            onMouseMove={() => index !== activeIndex && onMove(index)}
            onClick={action.run}
          >
            <Glyph path={action.icon} />
            <span>{action.label}</span>
            <span className="launcher-menu-keys">
              {action.keys?.map((key) => (
                <kbd key={key}>{key}</kbd>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
