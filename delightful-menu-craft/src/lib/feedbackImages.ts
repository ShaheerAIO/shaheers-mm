// Images a client attaches to preview-link feedback. The server re-checks all
// of this (bytes, size, count); checking here just fails fast with a clear message.

export const MAX_FEEDBACK_IMAGES = 5;
export const MAX_FEEDBACK_IMAGE_BYTES = 5 * 1024 * 1024;
export const FEEDBACK_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp';

export type FeedbackImageType = 'image/jpeg' | 'image/png' | 'image/webp';

/** The image type a file's first bytes prove (JPEG, PNG or WebP), or null. */
export function sniffImageType(bytes: Uint8Array): FeedbackImageType | null {
  const at = (offset: number, sig: number[]) =>
    bytes.length >= offset + sig.length && sig.every((b, i) => bytes[offset + i] === b);
  if (at(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  return null;
}

/** The file's real type, or an error message to show. */
export async function checkFeedbackImage(file: File): Promise<{ type: FeedbackImageType } | { error: string }> {
  if (file.size > MAX_FEEDBACK_IMAGE_BYTES) return { error: `${file.name} is larger than 5 MB.` };
  const type = sniffImageType(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  return type ? { type } : { error: `${file.name} isn't a JPEG, PNG or WebP image.` };
}
