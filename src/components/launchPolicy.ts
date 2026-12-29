import type { ApplicationDto } from '../lib/ipc';
import { t } from '../lib/i18n';

/**
 * Single source of truth for when an application can be opened: only when DeskPilot found
 * its program (`Available`). The backend refuses everything else, so offering it would
 * always end in an error.
 */
export function canLaunch(application: Pick<ApplicationDto, 'availability'>): boolean {
  return application.availability === 'Available';
}

/** Store apps are started by Windows itself, which has no "as administrator" option for them. */
export function canRunAsAdmin(application: Pick<ApplicationDto, 'availability' | 'sources'>): boolean {
  return canLaunch(application) && !application.sources.includes(t('Packaged apps'));
}
