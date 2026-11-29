import type { AdminMe } from '@mjk/contracts';
import type { ComponentType } from 'react';
import type { AdminPage, AdminRoute } from '../router.ts';
import { Placeholder } from './Placeholder.tsx';

/** What every screen gets: its route and the signed-in member (the role decides what it offers). */
export type ScreenProps = { route: AdminRoute; me: AdminMe };

// WP 2.5 replaces the entries one by one (page -> component); not_found is the shell's own.
export const screens: Record<Exclude<AdminPage, 'not_found'>, ComponentType<ScreenProps>> = {
  queue: Placeholder,
  photos: Placeholder,
  notices: Placeholder,
  notice: Placeholder,
  appeals: Placeholder,
  members: Placeholder,
  member: Placeholder,
  invites: Placeholder,
  audit: Placeholder,
  posting: Placeholder,
};
