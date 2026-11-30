import type { AdminMe } from '@mjk/contracts';
import type { ComponentType } from 'react';
import type { AdminPage, AdminRoute } from '../router.ts';
import { AppealsScreen } from './Appeals.tsx';
import { AuditScreen } from './Audit.tsx';
import { InvitesScreen } from './Invites.tsx';
import { MemberScreen, MembersScreen } from './Members.tsx';
import { NoticeScreen, NoticesScreen } from './Notices.tsx';
import { PhotosScreen } from './Photos.tsx';
import { PostingScreen } from './Posting.tsx';
import { QueueScreen } from './Queue.tsx';

/** What every screen gets: its route and the signed-in member (the role decides what it offers). */
export type ScreenProps = { route: AdminRoute; me: AdminMe };

// Page -> component; not_found is the shell's own.
export const screens: Record<Exclude<AdminPage, 'not_found'>, ComponentType<ScreenProps>> = {
  queue: QueueScreen,
  photos: PhotosScreen,
  notices: NoticesScreen,
  notice: NoticeScreen,
  appeals: AppealsScreen,
  members: MembersScreen,
  member: MemberScreen,
  invites: InvitesScreen,
  audit: AuditScreen,
  posting: PostingScreen,
};
