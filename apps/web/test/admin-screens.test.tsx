import type {
  AdminAction,
  AdminAuditItem,
  AdminInviteItem,
  AdminNoticeDetail,
  AdminPhotoQueueItem,
  AdminUserDetail,
} from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminMediaOrigin } from '../src/admin/media.ts';
import { AppealCard } from '../src/admin/screens/Appeals.tsx';
import { AuditRow } from '../src/admin/screens/Audit.tsx';
import { CreatedCode, InviteRow } from '../src/admin/screens/Invites.tsx';
import { MemberView } from '../src/admin/screens/Members.tsx';
import { NoticeView, TargetView } from '../src/admin/screens/Notices.tsx';
import { PhotoCard } from '../src/admin/screens/Photos.tsx';
import { PostingView } from '../src/admin/screens/Posting.tsx';
import { QueueView } from '../src/admin/screens/Queue.tsx';
import { setLocale } from '../src/paraglide/runtime.js';

// The admin screens' views (P3c E5): user text stays text, the role control follows the role, the invite code is
// shown once, a pending photo comes only from the admin preview route and a published one from the media origin.
// The views take their data as props, so they render without a network.

const ID = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5c';
const ID2 = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5d';
const EVIL = '<script>alert(1)</script>';
const ESCAPED = '&lt;script&gt;alert(1)&lt;/script&gt;';
const AT = '2026-11-29T10:00:00.000Z';
const MEDIA = adminMediaOrigin('admin.mjk.test');

beforeEach(() => setLocale('nl', { reload: false }));

const ok = (markup: string) => {
  expect(markup).not.toContain('<script');
  expect(markup).not.toContain('style=');
  expect(markup).not.toContain('dangerouslySetInnerHTML');
};

const action = (over: Partial<AdminAction> = {}): AdminAction => ({
  id: ID,
  target_kind: 'review',
  target_id: ID2,
  type: 'remove',
  ground_kind: 'terms',
  ground_ref: 'spam',
  facts: EVIL,
  automated: false,
  until: null,
  notice_id: null,
  sor_sent_at: null,
  created_at: AT,
  actor_handle: 'beheer_1',
  affected_handle: 'lid_1',
  ...over,
});

const notice = (target: AdminNoticeDetail['target'], over: Partial<AdminNoticeDetail> = {}): AdminNoticeDetail => ({
  id: ID,
  category: 'privacy',
  target_kind: 'review',
  target_id: ID2,
  received_at: AT,
  age_s: 7_300,
  urgent: false,
  runbook: null,
  decision: null,
  explanation: EVIL,
  notifier_name: EVIL,
  notifier_email: null,
  locale: 'nl',
  decided_at: null,
  target,
  actions: [action()],
  ...over,
});

const user = (over: Partial<AdminUserDetail> = {}): AdminUserDetail => ({
  id: ID,
  handle: 'lid_1',
  display_name: EVIL,
  email: 'lid@example.org',
  role: 'user',
  status: 'active',
  banned_until: null,
  ban_reason: null,
  trusted_at: null,
  trust_hold_at: null,
  profile_restricted_at: null,
  created_at: AT,
  approved_photos: 2,
  pending_photos: 1,
  reviews: 3,
  actions: [action()],
  ...over,
});

describe('the queue summary', () => {
  it('links to the queues and hides appeals from a moderator', () => {
    const base = {
      photos: { count: 2, oldest_age_s: 400 },
      notices: { count: 1, urgent: 1, oldest_age_s: 90_000 },
      changes: { count: 3, reports: 2, oldest_age_s: 7_200 },
    };
    const admin = renderToStaticMarkup(
      <QueueView summary={{ ...base, appeals: { count: 4 }, matches: { count: 0 } }} />,
    );
    expect(admin).toContain('href="/fotos"');
    expect(admin).toContain('href="/meldingen"');
    expect(admin).toContain('href="/bezwaren"');
    expect(admin).toContain('1 dringend');
    expect(admin).toContain('href="/wijzigingen"');
    expect(admin).toContain('href="/koppelen"');
    const mod = renderToStaticMarkup(<QueueView summary={{ ...base, appeals: null, matches: null }} />);
    expect(mod).not.toContain('/bezwaren');
    expect(mod).not.toContain('/koppelen');
    expect(mod).toContain('href="/wijzigingen"');
  });
});

describe('the photo queue', () => {
  const item: AdminPhotoQueueItem = {
    id: ID,
    review_id: ID2,
    museum_name: EVIL,
    author_handle: 'lid_1',
    alt_text: EVIL,
    width: 1200,
    height: 800,
    age_s: 100,
    author_approved: 0,
  };
  const card = (done: Parameters<typeof PhotoCard>[0]['done']) =>
    renderToStaticMarkup(
      <PhotoCard item={item} done={done} onApprove={() => {}} onReject={async () => {}} busy={false} fail={null} />,
    );

  it('shows the pending photo only through the admin preview, with its size and alt text', () => {
    const markup = card(null);
    expect(markup).toContain(`src="/api/admin/media/${ID}/preview?w=1200"`);
    expect(markup).toContain('width="1200"');
    expect(markup).toContain('height="800"');
    expect(markup).toContain(`alt="${ESCAPED}"`);
    expect(markup).not.toContain('media.');
    expect(markup).toContain('Goedkeuren');
    expect(markup).toContain('Afwijzen');
    ok(markup);
  });

  it('names the same file after a decision', () => {
    const markup = card({ kind: 'rejected', sameFile: 2 });
    expect(markup).toContain('Afgewezen.');
    expect(markup).toContain('2 andere foto');
    expect(markup).not.toContain('Goedkeuren');
  });
});

describe('a notice', () => {
  it('keeps the explanation, notifier, bodies and facts as text, and shows the reported body beside the current one', () => {
    const markup = renderToStaticMarkup(
      <NoticeView
        mediaOrigin={MEDIA}
        onDone={() => {}}
        notice={notice({
          kind: 'review',
          id: ID2,
          state: 'visible',
          museum_id: ID,
          museum_name: EVIL,
          user_id: ID,
          author_handle: 'lid_1',
          rating: 4,
          body: `nu: ${EVIL}`,
          reported_body: `toen: ${EVIL}`,
          edited_after_notice: true,
        })}
      />,
    );
    expect(markup).toContain(ESCAPED);
    expect(markup).toContain(`toen: ${ESCAPED}`);
    expect(markup).toContain(`nu: ${ESCAPED}`);
    expect(markup).toContain('Besluit nemen');
    ok(markup);
  });

  it('shows a published photo from the media origin and a pending one from the admin route', () => {
    const media = (over: Partial<Extract<AdminNoticeDetail['target'], { kind: 'media' }>>) =>
      renderToStaticMarkup(
        <TargetView
          mediaOrigin={MEDIA}
          target={{
            kind: 'media',
            id: ID2,
            state: 'approved',
            review_id: ID,
            user_id: ID,
            public_key: 'abc123',
            width: 1200,
            height: 800,
            ...over,
          }}
        />,
      );
    expect(media({})).toContain('src="https://media.mjk.test/p/abc123/1200.webp"');
    // A narrower photo has no 1200 variant: its own width is the largest it has.
    expect(media({ width: 900 })).toContain('src="https://media.mjk.test/p/abc123/900.webp"');
    // A photo that waits has its public_key already, and still never comes from the media origin.
    const pending = media({ state: 'pending_review' });
    expect(pending).toContain(`src="/api/admin/media/${ID2}/preview?w=1200"`);
    expect(pending).not.toContain('https://');
    expect(media({ state: 'removed' })).not.toContain('<img');
  });

  it('shows no decision forms once decided', () => {
    const markup = renderToStaticMarkup(
      <NoticeView
        mediaOrigin={MEDIA}
        onDone={() => {}}
        notice={notice({ kind: 'gone' }, { decision: 'no_action', decided_at: AT })}
      />,
    );
    expect(markup).not.toContain('Besluit nemen');
    expect(markup).toContain('Geen maatregel');
  });
});

describe('an appeal', () => {
  it('keeps the explanation as text and offers grant and deny while open', () => {
    const markup = renderToStaticMarkup(
      <AppealCard
        onDone={() => {}}
        item={{
          id: ID,
          target_kind: 'moderation_action',
          target_id: ID2,
          explanation: EVIL,
          received_at: AT,
          age_s: 10,
          decision: null,
          decided_at: null,
          original: action(),
        }}
      />,
    );
    expect(markup).toContain(ESCAPED);
    expect(markup).toContain('Bezwaar toewijzen');
    expect(markup).toContain('Bezwaar afwijzen');
    ok(markup);
  });
});

describe('a member', () => {
  const view = (own: boolean, isAdmin: boolean, u = user()) =>
    renderToStaticMarkup(<MemberView user={u} own={own} isAdmin={isAdmin} onChange={() => {}} />);

  it('keeps names and facts as text', () => {
    const markup = view(false, true);
    expect(markup).toContain(ESCAPED);
    expect(markup).toContain('lid@example.org');
    ok(markup);
  });

  it('offers the role to an admin and not to a moderator', () => {
    expect(view(false, true)).toContain('<option value="admin"');
    const mod = view(false, false);
    expect(mod).not.toContain('<option value="admin"');
    expect(mod).not.toContain('<h2>Rol</h2>');
    expect(mod).toContain('Vertrouwen geven');
  });

  it('offers nothing to change on one own account, and unban for a banned member', () => {
    const own = view(true, true);
    expect(own).not.toContain('<option value="admin"');
    expect(own).not.toContain('Vertrouwen geven');
    expect(view(false, false, user({ status: 'banned', trusted_at: AT }))).toContain('Blokkade opgeheven');
  });
});

describe('invites', () => {
  it('shows the code once, with the line that it is not shown again', () => {
    const markup = renderToStaticMarkup(
      <CreatedCode created={{ id: ID, code: 'CODE-1234', expires_at: AT, max_uses: 3 }} />,
    );
    expect(markup).toContain('CODE-1234');
    expect(markup).toContain('niet nog een keer getoond');
  });

  it('lists an invite without a code, revocable only while open', () => {
    const item: AdminInviteItem = {
      id: ID,
      note: EVIL,
      max_uses: 2,
      uses: 1,
      expires_at: AT,
      created_at: AT,
      created_by_handle: 'beheer_1',
      state: 'open',
    };
    const open = renderToStaticMarkup(<InviteRow item={item} onRevoked={() => {}} />);
    expect(open).toContain(ESCAPED);
    expect(open).toContain('Intrekken');
    ok(open);
    expect(renderToStaticMarkup(<InviteRow item={{ ...item, state: 'used' }} onRevoked={() => {}} />)).not.toContain(
      'Intrekken',
    );
  });
});

describe('the audit log', () => {
  it('shows the detail as text', () => {
    const item: AdminAuditItem = {
      id: '12',
      at: AT,
      actor_handle: null,
      actor_kind: 'system',
      action: 'user.trust',
      target_kind: 'user',
      target_id: ID,
      detail: { note: EVIL, automatic: true },
    };
    const markup = renderToStaticMarkup(<AuditRow item={item} />);
    expect(markup).toContain(`note=${ESCAPED}, automatic=true`);
    ok(markup);
  });
});

describe('posting', () => {
  const posting = { state: 'paused', changed_at: AT, changed_by_handle: EVIL } as const;
  it('gives an admin the switch and a moderator only the state', () => {
    const admin = renderToStaticMarkup(<PostingView posting={posting} isAdmin onChange={() => {}} />);
    expect(admin).toContain('Plaatsen heropenen');
    expect(admin).toContain(ESCAPED);
    const mod = renderToStaticMarkup(<PostingView posting={posting} isAdmin={false} onChange={() => {}} />);
    expect(mod).toContain('gepauzeerd');
    expect(mod).not.toContain('<button');
    ok(admin);
  });
});
