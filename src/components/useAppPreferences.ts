import { useCallback, useEffect, useMemo, useState } from 'react';
import { deskpilotApi, IpcError, type AppPreferenceDto } from '../lib/ipc';
import { t } from '../lib/i18n';

export type PreferenceEdit =
  | { kind: 'pinned'; value: boolean }
  | { kind: 'hidden'; value: boolean }
  | { kind: 'alias'; value: string | null };

/** Alias per application id, for search. */
export function aliasMap(preferences: ReadonlyArray<AppPreferenceDto>): Map<string, string> {
  return new Map(preferences.flatMap((p) => (p.alias ? [[p.applicationId, p.alias] as const] : [])));
}

export interface PreferenceError {
  applicationId: string;
  message: string;
}

/** Loads the pinned/hidden/alias choices and saves changes; the backend owns the rules. */
export function useAppPreferences(load: boolean) {
  const [preferences, setPreferences] = useState<AppPreferenceDto[]>([]);
  const [error, setError] = useState<PreferenceError | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!load) return;
    deskpilotApi
      .getAppPreferences()
      .then((list) => Array.isArray(list) && setPreferences(list))
      .catch(() => {});
  }, [load]);

  const edit = useCallback(async (applicationId: string, change: PreferenceEdit): Promise<boolean> => {
    setIsSaving(true);
    setError(null);
    try {
      const list =
        change.kind === 'pinned'
          ? await deskpilotApi.setAppPinned(applicationId, change.value)
          : change.kind === 'hidden'
            ? await deskpilotApi.setAppHidden(applicationId, change.value)
            : await deskpilotApi.setAppAlias(applicationId, change.value);
      setPreferences(list);
      return true;
    } catch (err) {
      const message = IpcError.fromResponse(err).message || t('The change could not be saved.');
      setError({ applicationId, message });
      return false;
    } finally {
      setIsSaving(false);
    }
  }, []);

  const byId = useMemo(() => new Map(preferences.map((p) => [p.applicationId, p])), [preferences]);
  const aliases = useMemo(() => aliasMap(preferences), [preferences]);
  return { preferences, byId, aliases, edit, error, isSaving };
}
