export const MAX_VIDEO_SIZE_BYTES = 10 * 1024 * 1024 * 1024;
export const UPLOAD_PART_SIZE_BYTES = 64 * 1024 * 1024;
export const MAX_PART_URLS_PER_REQUEST = 100;

/** Accepted content types and the file extensions that match each one. */
export const ACCEPTED_VIDEO_TYPES: Readonly<Record<string, string>> = {
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
} as const;
