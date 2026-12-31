import { useCallback, useEffect, useRef, useState } from 'react';
import { deskpilotApi, IpcError, type MusicAction, type MusicDto } from '../lib/ipc';
import { t, translateMessage } from '../lib/i18n';
import { Glyph } from './GlyphTile';
import { PictureCanvas } from './PictureCanvas';
import { MUSIC_ICONS } from './quickRows';

/** Players need a moment before Windows knows about the new song. */
const REFRESH_MS = 1000;

export interface MusicControl {
  /** Null while nothing plays; undefined until it is known. */
  music: MusicDto | null | undefined;
  picture: Blob | null;
  error: string | null;
  control: (action: MusicAction) => void;
}

/** Reads what is playing, again and again while `active`. */
export function useMusic(active: boolean): MusicControl {
  const [music, setMusic] = useState<MusicDto | null>();
  const [picture, setPicture] = useState<Blob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  const read = useCallback(async () => {
    const found = await deskpilotApi.getMusic().catch(() => null);
    if (activeRef.current) setMusic(found && typeof found.title === 'string' ? found : null);
  }, []);

  useEffect(() => {
    setError(null);
    if (!active) {
      setMusic(undefined);
      setPicture(null);
      return;
    }
    void read();
    const timer = setInterval(() => void read(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, read]);

  const song = music ? `${music.player}\n${music.title}\n${music.artist}` : null;
  useEffect(() => {
    setPicture(null);
    if (!song) return;
    let current = true;
    deskpilotApi
      .getMusicPicture()
      .then((p) => current && setPicture(p))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [song]);

  const control = useCallback(
    (action: MusicAction) => {
      setError(null);
      if (action === 'play-pause') setMusic((m) => m && { ...m, playing: !m.playing });
      deskpilotApi.controlMusic(action).then(
        () => read(),
        (err) => setError(IpcError.fromResponse(err).message)
      );
    },
    [read]
  );
  return { music, picture, error, control };
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What is playing on this PC, with its buttons. */
export function MusicPanel({ music, picture, error, control }: MusicControl) {
  if (music === undefined) return <div className="launcher-ask" />;
  if (music === null) {
    return (
      <div className="launcher-ask" role="status">
        <h2>{t('Nothing is playing')}</h2>
        <p>{t('Start a song or a video in any app, and it shows up here.')}</p>
      </div>
    );
  }
  const { title, artist, playing, player, positionMs, lengthMs } = music;
  const names = { previous: t('Previous song'), 'play-pause': playing ? t('Pause') : t('Play'), next: t('Next song') };
  return (
    <div className="launcher-music">
      <div className="launcher-music-cover" aria-hidden="true">
        {picture ? <PictureCanvas picture={picture} maxSize={400} /> : <Glyph path="M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z" />}
      </div>
      <div className="launcher-music-text">
        {player && <p>{playing ? t('Playing in {0}', capitalize(player)) : t('Paused in {0}', capitalize(player))}</p>}
        <h2>{title}</h2>
        {artist && <p className="launcher-music-artist">{artist}</p>}
        {lengthMs !== null && (
          <div className="launcher-music-track" aria-hidden="true">
            <span style={{ width: `${Math.min(100, ((positionMs ?? 0) / lengthMs) * 100)}%` }} />
          </div>
        )}
        <div className="launcher-music-buttons">
          {(['previous', 'play-pause', 'next'] as const).map((action) => (
            <button
              key={action}
              type="button"
              tabIndex={-1}
              className={action === 'play-pause' ? 'primary' : undefined}
              aria-label={names[action]}
              // Keeps the keyboard in the search field.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => control(action)}
            >
              <Glyph path={action !== 'play-pause' ? MUSIC_ICONS[action] : playing ? 'M9 5v14M15 5v14' : 'M8 5v14l11-7z'} />
            </button>
          ))}
        </div>
        {error && <p role="alert">{translateMessage(error)}</p>}
      </div>
    </div>
  );
}
