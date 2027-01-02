import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadAppUpdates, useAppUpdates } from '../lib/appUpdates';
import {
  deskpilotApi,
  type AppDetailsDto,
  type AppUpdateDto,
  type ApplicationDto,
  type InstallJobDto,
  type UninstallEndedDto,
} from '../lib/ipc';
import { INSTALL_CHANGED_EVENT, onTauriEvent, UNINSTALL_ENDED_EVENT } from '../lib/tauriEnv';

const REFRESH_SCREEN_TIME_MS = 30_000;

export interface AppFacts {
  details: ReadonlyMap<string, AppDetailsDto>;
  /** Seconds per day for the last seven days, today last. Null while screen time is off. */
  screenTime: ReadonlyMap<string, number[]> | null;
  updates: ReadonlyMap<string, AppUpdateDto>;
  /** Updates of apps that are not in DeskPilot's list. */
  otherUpdates: AppUpdateDto[];
  /** winget name of the app that is being updated. */
  updatingId: string | null;
  startUpdate: (update: AppUpdateDto) => Promise<void>;
  /** The app whose uninstaller is open. */
  uninstallingId: string | null;
  startUninstall: (application: ApplicationDto) => Promise<void>;
  /** What the last uninstaller did, until something else happens. */
  uninstalled: { name: string; isRemoved: boolean } | null;
}

/** Sizes, screen time and updates of the apps, while the Apps page is shown. */
export function useAppFacts(
  applications: ApplicationDto[],
  isShown: boolean,
  refreshApps: () => void
): AppFacts {
  const [details, setDetails] = useState<ReadonlyMap<string, AppDetailsDto>>(new Map());
  const [screenTime, setScreenTime] = useState<ReadonlyMap<string, number[]> | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [uninstallingId, setUninstallingId] = useState<string | null>(null);
  const [uninstalled, setUninstalled] = useState<AppFacts['uninstalled']>(null);
  const isWaitingForWindows = useRef(false);
  const names = useRef(new Map<string, string>());
  const { updates: allUpdates } = useAppUpdates();

  // Sizes that Windows knows come at once. The others are added when they are measured.
  useEffect(() => {
    if (!isShown || applications.length === 0) return;
    let isCurrent = true;
    const load = async (measure: boolean) => {
      const list = await deskpilotApi.getAppDetails(measure);
      if (isCurrent && Array.isArray(list)) setDetails(new Map(list.map((d) => [d.applicationId, d])));
    };
    load(false)
      .then(() => load(true))
      .catch(() => {});
    void loadAppUpdates();
    return () => {
      isCurrent = false;
    };
  }, [applications, isShown]);

  useEffect(() => {
    if (!isShown) return;
    let isCurrent = true;
    const load = () => {
      deskpilotApi
        .getScreenTime()
        .then((time) => {
          if (!isCurrent) return;
          const isOn = time?.isEnabled && Array.isArray(time.apps);
          setScreenTime(isOn ? new Map(time.apps.map((a) => [a.applicationId, a.seconds])) : null);
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, REFRESH_SCREEN_TIME_MS);
    window.addEventListener('focus', load);
    return () => {
      isCurrent = false;
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [isShown]);

  const { updates, otherUpdates } = useMemo(() => {
    const ids = new Set(applications.map((a) => a.id));
    const updates = new Map<string, AppUpdateDto>();
    const otherUpdates: AppUpdateDto[] = [];
    for (const update of allUpdates) {
      const id = update.applicationId;
      if (id && ids.has(id) && !updates.has(id)) updates.set(id, update);
      else otherUpdates.push(update);
    }
    return { updates, otherUpdates };
  }, [applications, allUpdates]);

  useEffect(
    () =>
      onTauriEvent<InstallJobDto | null>(INSTALL_CHANGED_EVENT, (job) => {
        if (!job?.isDone) return;
        setUpdatingId(null);
        refreshApps();
      }),
    [refreshApps]
  );

  const startUpdate = useCallback(async (update: AppUpdateDto) => {
    setUpdatingId(update.id);
    try {
      await deskpilotApi.installApps([update.id], true, true);
    } catch (err) {
      setUpdatingId(null);
      throw err;
    }
  }, []);

  useEffect(() => {
    names.current = new Map([...names.current, ...applications.map((a) => [a.id, a.displayName] as const)]);
  }, [applications]);

  // An uninstaller may have been opened before this page was left.
  useEffect(() => {
    if (!isShown) return;
    deskpilotApi
      .getOpenUninstaller()
      .then((id) => setUninstallingId(id ?? null))
      .catch(() => {});
  }, [isShown]);

  useEffect(
    () =>
      onTauriEvent<UninstallEndedDto>(UNINSTALL_ENDED_EVENT, ({ applicationId, isRemoved }) => {
        setUninstallingId(null);
        setUninstalled({ name: names.current.get(applicationId) ?? '', isRemoved });
        refreshApps();
      }),
    [refreshApps]
  );

  // Windows doesn't tell when its own page was used, so look again when the user is back.
  useEffect(() => {
    const onFocus = () => {
      if (!isWaitingForWindows.current) return;
      isWaitingForWindows.current = false;
      refreshApps();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshApps]);

  const startUninstall = useCallback(async (application: ApplicationDto) => {
    setUninstalled(null);
    const opened = await deskpilotApi.uninstallApplication(application.id, true);
    if (opened === 'uninstaller') setUninstallingId(application.id);
    else isWaitingForWindows.current = true;
  }, []);

  return {
    details,
    screenTime,
    updates,
    otherUpdates,
    updatingId,
    startUpdate,
    uninstallingId,
    startUninstall,
    uninstalled,
  };
}
