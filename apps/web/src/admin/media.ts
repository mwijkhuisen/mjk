/** `https://media.<host without a leading "admin.">`: where published photos come from (the admin CSP allows it). */
export const adminMediaOrigin = (hostname: string): string =>
  `https://media.${hostname.startsWith('admin.') ? hostname.slice('admin.'.length) : hostname}`;

/** A pending photo is shown only through the api's staff preview (E3), never from the media origin. */
export const previewUrl = (id: string, w: 400 | 1200): string => `/api/admin/media/${id}/preview?w=${w}`;
