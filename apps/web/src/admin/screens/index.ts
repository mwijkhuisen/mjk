import type { AdminMe } from '@mjk/contracts';
import type { ComponentType } from 'react';
import type { AdminPage, AdminRoute } from '../router.ts';
import { AppealsScreen } from './Appeals.tsx';
import { AuditScreen } from './Audit.tsx';
import { ChangesScreen } from './curation/Changes.tsx';
import { ListsScreen } from './curation/Lists.tsx';
import { MatchesScreen } from './curation/Matches.tsx';
import { MuseumScreen, MuseumsScreen } from './curation/Museums.tsx';
import { SyncScreen, SyncsScreen } from './curation/SyncRuns.tsx';
import { InvitesScreen } from './Invites.tsx';
import { MemberScreen, MembersScreen } from './Members.tsx';
import { NoticeScreen, NoticesScreen } from './Notices.tsx';
import { PhotosScreen } from './Photos.tsx';
import { PostingScreen } from './Posting.tsx';
import { QueueScreen } from './Queue.tsx';
import { StatusScreen } from './status/Status.tsx';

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
  museums: MuseumsScreen,
  museum: MuseumScreen,
  changes: ChangesScreen,
  syncs: SyncsScreen,
  sync: SyncScreen,
  matches: MatchesScreen,
  lists: ListsScreen,
  status: StatusScreen,
};
