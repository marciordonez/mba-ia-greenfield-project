import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Job, UnrecoverableError } from 'bullmq';
import { Repository } from 'typeorm';
import {
  type ProcessVideoJob,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { FfmpegService, InvalidVideoError } from './ffmpeg.service';

/** Time ffmpeg has to read the original through the signed URL. */
const SOURCE_URL_EXPIRATION_SECONDS = 3600;
const INVALID_FILE_REASON = 'The file is not a readable video';
const FAILED_REASON = 'Processing failed after several attempts';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    @InjectRepository(Video)
    private readonly videos: Repository<Video>,
    private readonly storage: StorageService,
    private readonly ffmpeg: FfmpegService,
  ) {
    super();
  }

  async process(job: Job<ProcessVideoJob>): Promise<void> {
    const video = await this.videos.findOneBy({ id: job.data.videoId });
    // Deliveries may repeat: only a video waiting for processing is handled.
    if (video?.status !== VideoStatus.PROCESSING) return;

    try {
      await this.generate(video);
    } catch (error) {
      this.logger.error(`Processing of video ${video.id} failed`, error);
      if (error instanceof InvalidVideoError) {
        await this.markAsError(video.id, INVALID_FILE_REASON);
        throw new UnrecoverableError(INVALID_FILE_REASON);
      }
      if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
        await this.markAsError(video.id, FAILED_REASON);
      }
      throw error;
    }
  }

  /** Covers jobs that fail without reaching `process`, such as stalled ones. */
  @OnWorkerEvent('failed')
  async onFailed(job?: Job<ProcessVideoJob>): Promise<void> {
    if (job && (await job.getState()) === 'failed') {
      await this.markAsError(job.data.videoId, FAILED_REASON);
    }
  }

  private async generate(video: Video): Promise<void> {
    const source = await this.storage.getDownloadUrl(video.storage_key, {
      expiresInSeconds: SOURCE_URL_EXPIRATION_SECONDS,
      internal: true,
    });
    const metadata = await this.ffmpeg.probe(source);
    const thumbnail = await this.ffmpeg.extractThumbnail(
      source,
      metadata.durationSeconds,
    );
    // Fixed key: repeating the job overwrites instead of duplicating.
    const thumbnailKey = `videos/${video.id}/thumbnail.jpg`;
    await this.storage.putObject(thumbnailKey, thumbnail, 'image/jpeg');

    await this.videos.update(
      { id: video.id, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        thumbnail_key: thumbnailKey,
        duration_seconds: metadata.durationSeconds,
        width: metadata.width,
        height: metadata.height,
        video_codec: metadata.videoCodec,
        audio_codec: metadata.audioCodec,
        container_format: metadata.containerFormat,
        error_reason: null,
      },
    );
  }

  private async markAsError(id: string, reason: string): Promise<void> {
    await this.videos.update(
      { id, status: VideoStatus.PROCESSING },
      { status: VideoStatus.ERROR, error_reason: reason },
    );
  }
}
