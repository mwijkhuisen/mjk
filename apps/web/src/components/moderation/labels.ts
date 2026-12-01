import type { ActionTarget, GROUNDS, GroundKind, SorType } from '@mjk/contracts';
import { m } from '../../paraglide/messages.js';

// The names of action types, targets and grounds, shared by the member's statements and the admin screens.
// Each message is chosen by name from a record, never by a computed key.

export const TYPE: Record<SorType, () => string> = {
  reject: m.mod_type_reject,
  remove: m.mod_type_remove,
  restrict: m.mod_type_restrict,
  ban: m.mod_type_ban,
};

export const TARGET: Record<ActionTarget, () => string> = {
  review: m.mod_target_review,
  media: m.mod_target_media,
  profile: m.mod_target_profile,
  user: m.mod_target_user,
};

export const KIND: Record<GroundKind, () => string> = { law: m.mod_kind_law, terms: m.mod_kind_terms };

export const GROUND: Record<(typeof GROUNDS)[GroundKind][number], () => string> = {
  copyright: m.mod_g_copyright,
  portrait_right: m.mod_g_portrait_right,
  privacy: m.mod_g_privacy,
  defamation: m.mod_g_defamation,
  csam: m.mod_g_csam,
  threat: m.mod_g_threat,
  other_illegal: m.mod_g_other_illegal,
  spam: m.mod_g_spam,
  offensive: m.mod_g_offensive,
  off_topic: m.mod_g_off_topic,
  not_own_work: m.mod_g_not_own_work,
  recognisable_people: m.mod_g_recognisable_people,
  artwork: m.mod_g_artwork,
  other_terms: m.mod_g_other_terms,
};

export const groundText = (ref: string): string =>
  Object.hasOwn(GROUND, ref) ? GROUND[ref as keyof typeof GROUND]() : m.mod_g_unknown();
