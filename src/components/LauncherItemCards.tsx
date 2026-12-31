import { useEffect, useState } from 'react';
import {
  deskpilotApi,
  IpcError,
  type ApplicationDto,
  type LauncherItemsDto,
  type SiteDto,
  type SnippetDto,
  type WorkspaceDto,
  type WorkspaceItemDto,
} from '../lib/ipc';
import { t, translateMessage } from '../lib/i18n';
import { AppIcon } from './AppIcon';
import { foldText } from './appSearch';
import { canLaunch } from './launchPolicy';

const MAX_ITEMS = 12;

/** The saved items, and a way to change them that reports what went wrong. */
function useLauncherItems() {
  const [items, setItems] = useState<LauncherItemsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    deskpilotApi
      .getLauncherItems()
      .then((i) => i && Array.isArray(i.snippets) && setItems(i))
      .catch((err) => setError(IpcError.fromResponse(err).message));
  }, []);

  const change = async (request: () => Promise<LauncherItemsDto>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      setItems(await request());
      return true;
    } catch (err) {
      setError(IpcError.fromResponse(err).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { items, error, setError, busy, change };
}

interface WordAndNameProps {
  id: string;
  word: string;
  name: string;
  onWord: (word: string) => void;
  onName: (name: string) => void;
}

function WordAndName({ id, word, name, onWord, onName }: WordAndNameProps) {
  return (
    <div className="settings-form-pair">
      <label htmlFor={`${id}-word`}>
        <span>{t('Word to type')}</span>
        <input id={`${id}-word`} type="text" maxLength={20} autoComplete="off" spellCheck={false} autoFocus value={word} onChange={(e) => onWord(e.target.value)} />
      </label>
      <label htmlFor={`${id}-name`}>
        <span>{t('Name')}</span>
        <input id={`${id}-name`} type="text" maxLength={80} autoComplete="off" value={name} onChange={(e) => onName(e.target.value)} />
      </label>
    </div>
  );
}

interface FormButtonsProps {
  busy: boolean;
  onCancel: () => void;
  onRemove?: () => void;
}

function FormButtons({ busy, onCancel, onRemove }: FormButtonsProps) {
  return (
    <div className="settings-form-buttons">
      {onRemove && (
        <button type="button" className="settings-button" disabled={busy} onClick={onRemove}>
          {t('Remove')}
        </button>
      )}
      <button type="button" className="settings-button" onClick={onCancel}>
        {t('Cancel')}
      </button>
      <button type="submit" className="settings-button primary" disabled={busy}>
        {t('Save')}
      </button>
    </div>
  );
}

function ErrorText({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className="settings-error" role="alert">
      {translateMessage(error)}
    </p>
  );
}

interface SavedRowProps {
  word: string;
  detail: string;
  onEdit: () => void;
}

function SavedRow({ word, detail, onEdit }: SavedRowProps) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-label">{word}</span>
        <span className="settings-row-help settings-one-line">{detail}</span>
      </div>
      <button type="button" className="settings-button" aria-label={t('Edit {0}', word)} onClick={onEdit}>
        {t('Edit')}
      </button>
    </div>
  );
}

/** Texts the launcher pastes when their word is typed. */
export function SavedTextCard() {
  const { items, error, setError, busy, change } = useLauncherItems();
  /** The text being edited; without an ID it is a new one. */
  const [draft, setDraft] = useState<(Omit<SnippetDto, 'id'> & { id: string | null }) | null>(null);

  const edit = (next: typeof draft) => {
    setError(null);
    setDraft(next);
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    // Without a name, the word is its name.
    const name = draft.name.trim() || draft.word;
    if (await change(() => deskpilotApi.saveSnippet(draft.id, draft.word, name, draft.text))) setDraft(null);
  };

  return (
    <section className="settings-card" aria-labelledby="settings-saved-text">
      <h2 id="settings-saved-text" className="settings-card-title">
        {t('Saved text')}
      </h2>
      <p className="settings-muted">
        {t('Type its word in the launcher to paste it. Kept on this PC only. Don’t save passwords here.')}
      </p>
      {draft ? (
        <form className="settings-form" onSubmit={(e) => void save(e)}>
          <WordAndName
            id="saved-text"
            word={draft.word}
            name={draft.name}
            onWord={(word) => setDraft({ ...draft, word })}
            onName={(name) => setDraft({ ...draft, name })}
          />
          <label htmlFor="saved-text-text">
            <span>{t('Text')}</span>
            <textarea
              id="saved-text-text"
              rows={4}
              maxLength={5000}
              value={draft.text}
              onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            />
          </label>
          <ErrorText error={error} />
          <FormButtons
            busy={busy}
            onCancel={() => edit(null)}
            onRemove={
              draft.id === null
                ? undefined
                : () => void change(() => deskpilotApi.removeLauncherItem(draft.id ?? '')).then((ok) => ok && setDraft(null))
            }
          />
        </form>
      ) : (
        <>
          {items?.snippets.map((s) => (
            <SavedRow key={s.id} word={s.word} detail={s.text} onEdit={() => edit(s)} />
          ))}
          <ErrorText error={error} />
          <div className="settings-form-buttons">
            <button
              type="button"
              className="settings-button primary"
              onClick={() => edit({ id: null, word: '', name: '', text: '' })}
            >
              + {t('Add text')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** Ready-made addresses, because the one that searches a site is hard to find. */
const SITE_EXAMPLES: Omit<SiteDto, 'id'>[] = [
  { word: 'amazon', name: 'Amazon', url: 'https://www.amazon.com/s?k={words}' },
  { word: 'reddit', name: 'Reddit', url: 'https://www.reddit.com/search/?q={words}' },
  { word: 'ebay', name: 'eBay', url: 'https://www.ebay.com/sch/i.html?_nkw={words}' },
  { word: 'gmail', name: 'Gmail', url: 'https://mail.google.com/mail/u/0/#search/{words}' },
];

/** Words that open a website, or search it. */
export function WebsitesCard() {
  const { items, error, setError, busy, change } = useLauncherItems();
  const [draft, setDraft] = useState<(Omit<SiteDto, 'id'> & { id: string | null }) | null>(null);

  const edit = (next: typeof draft) => {
    setError(null);
    setDraft(next);
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const name = draft.name.trim() || draft.word;
    if (await change(() => deskpilotApi.saveSite(draft.id, draft.word, name, draft.url))) setDraft(null);
  };
  const examples = SITE_EXAMPLES.filter((s) => !items?.sites?.some((saved) => saved.word === s.word));

  return (
    <section className="settings-card" aria-labelledby="settings-websites">
      <h2 id="settings-websites" className="settings-card-title">
        {t('Website shortcuts')}
      </h2>
      <p className="settings-muted">{t('Your own word opens any website. Some can also search it, as in “amazon headphones”.')}</p>
      {draft ? (
        <form className="settings-form" onSubmit={(e) => void save(e)}>
          {draft.id === null && examples.length > 0 && (
            <div className="settings-form-add">
              {examples.map((s) => (
                <button key={s.word} type="button" className="settings-button" onClick={() => setDraft({ id: null, ...s })}>
                  {s.name}
                </button>
              ))}
            </div>
          )}
          <WordAndName
            id="website"
            word={draft.word}
            name={draft.name}
            onWord={(word) => setDraft({ ...draft, word })}
            onName={(name) => setDraft({ ...draft, name })}
          />
          <label htmlFor="website-url">
            <span>{t('Address')}</span>
            <input
              id="website-url"
              type="text"
              inputMode="url"
              maxLength={1000}
              autoComplete="off"
              spellCheck={false}
              placeholder="https://"
              value={draft.url}
              onChange={(e) => setDraft({ ...draft, url: e.target.value })}
            />
          </label>
          <p className="settings-muted">{t('To search the site, write {words} in the address where your words go.')}</p>
          <ErrorText error={error} />
          <FormButtons
            busy={busy}
            onCancel={() => edit(null)}
            onRemove={
              draft.id === null
                ? undefined
                : () => void change(() => deskpilotApi.removeLauncherItem(draft.id ?? '')).then((ok) => ok && setDraft(null))
            }
          />
        </form>
      ) : (
        <>
          {items?.sites?.map((s) => (
            <SavedRow key={s.id} word={s.word} detail={s.url} onEdit={() => edit(s)} />
          ))}
          <ErrorText error={error} />
          <div className="settings-form-buttons">
            <button
              type="button"
              className="settings-button primary"
              onClick={() => edit({ id: null, word: '', name: '', url: '' })}
            >
              + {t('Add a website')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

const FOLDER_ICON = 'M3 6h6l2 2h10v11H3z';

/** Words that open several apps and folders. */
export function WorkspacesCard() {
  const { items, error, setError, busy, change } = useLauncherItems();
  const [draft, setDraft] = useState<(Omit<WorkspaceDto, 'id'> & { id: string | null }) | null>(null);
  const [adding, setAdding] = useState(false);

  const edit = (next: typeof draft) => {
    setError(null);
    setAdding(false);
    setDraft(next);
  };
  const add = (item: WorkspaceItemDto) =>
    setDraft((d) => (d && !d.items.some((i) => i.id === item.id) ? { ...d, items: [...d.items, item] } : d));
  const addFolder = async () => {
    setError(null);
    try {
      const folder = await deskpilotApi.pickWorkspaceFolder();
      if (folder) add(folder);
    } catch (err) {
      setError(IpcError.fromResponse(err).message);
    }
  };
  const move = (from: number) =>
    setDraft((d) => {
      if (!d) return d;
      const list = [...d.items];
      list.splice(from - 1, 0, ...list.splice(from, 1));
      return { ...d, items: list };
    });
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const name = draft.name.trim() || draft.word;
    const ids = draft.items.map((i) => i.id);
    if (await change(() => deskpilotApi.saveWorkspace(draft.id, draft.word, name, ids))) edit(null);
  };
  const isFull = (draft?.items.length ?? 0) >= MAX_ITEMS;

  return (
    <section className="settings-card" aria-labelledby="settings-workspace-list">
      <h2 id="settings-workspace-list" className="settings-card-title">
        {t('Workspaces')}
      </h2>
      <p className="settings-muted">{t('One word opens all the apps and folders you need. Apps that are already open aren’t opened twice.')}</p>
      {draft ? (
        <form className="settings-form" onSubmit={(e) => void save(e)}>
          <WordAndName
            id="workspace"
            word={draft.word}
            name={draft.name}
            onWord={(word) => setDraft({ ...draft, word })}
            onName={(name) => setDraft({ ...draft, name })}
          />
          <span className="settings-form-label">{t('Opens these, in this order')}</span>
          {draft.items.length > 0 && (
            <ol className="settings-workspace-items">
              {draft.items.map((item, index) => (
                <li key={item.id}>
                  {item.kind === 'app' ? (
                    <AppIcon applicationId={item.id} displayName={item.name} className="settings-item-icon" />
                  ) : (
                    <svg className="settings-item-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
                      <path d={FOLDER_ICON} />
                    </svg>
                  )}
                  <span className="settings-one-line">{item.kind === 'folder' ? t('{0} folder', item.name) : item.name}</span>
                  {index > 0 && (
                    <button type="button" aria-label={t('Move {0} up', item.name)} onClick={() => move(index)}>
                      ↑
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={t('Remove {0}', item.name)}
                    onClick={() => setDraft({ ...draft, items: draft.items.filter((i) => i.id !== item.id) })}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ol>
          )}
          <div className="settings-form-add">
            <button type="button" className="settings-button" aria-expanded={adding} disabled={isFull} onClick={() => setAdding(!adding)}>
              + {t('Add an app')}
            </button>
            <button type="button" className="settings-button" disabled={isFull} onClick={() => void addFolder()}>
              + {t('Add a folder')}
            </button>
          </div>
          {adding && !isFull && (
            <AppChoice
              chosen={draft.items.map((i) => i.id)}
              onChoose={(app) => {
                add({ kind: 'app', id: app.id, name: app.displayName });
                setAdding(false);
              }}
            />
          )}
          <ErrorText error={error} />
          <FormButtons
            busy={busy}
            onCancel={() => edit(null)}
            onRemove={
              draft.id === null
                ? undefined
                : () => void change(() => deskpilotApi.removeLauncherItem(draft.id ?? '')).then((ok) => ok && edit(null))
            }
          />
        </form>
      ) : (
        <>
          {items?.workspaces.map((w) => (
            <SavedRow key={w.id} word={w.word} detail={w.items.map((i) => i.name).join(', ')} onEdit={() => edit(w)} />
          ))}
          <ErrorText error={error} />
          <div className="settings-form-buttons">
            <button
              type="button"
              className="settings-button primary"
              onClick={() => edit({ id: null, word: '', name: '', items: [] })}
            >
              + {t('Add a workspace')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** Installed apps to choose from, with a filter because a PC has many. */
function AppChoice({ chosen, onChoose }: { chosen: string[]; onChoose: (app: ApplicationDto) => void }) {
  const [apps, setApps] = useState<ApplicationDto[]>([]);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    deskpilotApi
      .listApplications()
      .then((list) => Array.isArray(list) && setApps(list))
      .catch(() => {});
  }, []);

  const wanted = foldText(filter.trim());
  const shown = apps
    .filter((a) => canLaunch(a) && !chosen.includes(a.id) && foldText(a.displayName).includes(wanted))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  return (
    <div className="settings-app-picker">
      <input
        type="search"
        autoFocus
        aria-label={t('Find an app')}
        placeholder={t('Find an app')}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          // Enter takes the first match instead of saving the workspace.
          e.preventDefault();
          if (shown.length) onChoose(shown[0]);
        }}
      />
      <ul>
        {shown.map((app) => (
          <li key={app.id}>
            <button type="button" onClick={() => onChoose(app)}>
              <AppIcon applicationId={app.id} displayName={app.displayName} className="settings-item-icon" />
              {app.displayName}
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="settings-muted">{t('No app matches.')}</li>}
      </ul>
    </div>
  );
}
