export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';
export const VIDEO_JOB_ATTEMPTS = 3;
export const VIDEO_JOB_BACKOFF_MS = 5_000;
/** How long the API waits for the queue before answering 503. */
export const PUBLISH_TIMEOUT_MS = 5_000;

export interface ProcessVideoJob {
  videoId: string;
}
