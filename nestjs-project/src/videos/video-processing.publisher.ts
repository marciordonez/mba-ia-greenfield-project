import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  PROCESS_VIDEO_JOB,
  type ProcessVideoJob,
  PUBLISH_TIMEOUT_MS,
  VIDEO_JOB_ATTEMPTS,
  VIDEO_JOB_BACKOFF_MS,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/queue.constants';

@Injectable()
export class VideoProcessingPublisher {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<ProcessVideoJob>,
  ) {}

  /**
   * Publishes at most one live job per video (`jobId` = video id). Rejects when
   * the queue does not answer in time.
   */
  async publish(videoId: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('Timed out publishing to the queue')),
        PUBLISH_TIMEOUT_MS,
      );
    });

    try {
      await Promise.race([this.enqueue(videoId), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async enqueue(videoId: string): Promise<void> {
    // A finished job with the same id would make `add` silently do nothing.
    const previous = await this.queue.getJob(videoId);
    if (
      previous &&
      ['failed', 'completed'].includes(await previous.getState())
    ) {
      await previous.remove();
    }

    await this.queue.add(
      PROCESS_VIDEO_JOB,
      { videoId },
      {
        jobId: videoId,
        attempts: VIDEO_JOB_ATTEMPTS,
        backoff: { type: 'exponential', delay: VIDEO_JOB_BACKOFF_MS },
        removeOnComplete: true,
      },
    );
  }
}
