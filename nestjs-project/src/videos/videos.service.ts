import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { extname } from 'path';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  InvalidPartNumberException,
  InvalidUploadStateException,
  ProcessingUnavailableException,
  UnsupportedVideoFormatException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { VideoProcessingPublisher } from './video-processing.publisher';
import {
  ACCEPTED_VIDEO_TYPES,
  MAX_VIDEO_SIZE_BYTES,
  UPLOAD_PART_SIZE_BYTES,
} from './videos.constants';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_PUBLIC_ID_ATTEMPTS = 3;
const MAX_TITLE_LENGTH = 255;

export interface CreateUploadInput {
  filename: string;
  title?: string;
  contentType: string;
  sizeBytes: number;
}

export interface CreatedUpload {
  video: Video;
  partSize: number;
  partCount: number;
}

export interface PartUploadUrl {
  partNumber: number;
  url: string;
}

function isPublicIdCollision(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const { code, detail } = error as QueryFailedError & {
    code?: string;
    detail?: string;
  };
  return code === PG_UNIQUE_VIOLATION && !!detail?.includes('public_id');
}

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videos: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storage: StorageService,
    private readonly publisher: VideoProcessingPublisher,
  ) {}

  async createUpload(
    userId: string,
    input: CreateUploadInput,
  ): Promise<CreatedUpload> {
    const extension = extname(input.filename);
    if (
      !Object.hasOwn(ACCEPTED_VIDEO_TYPES, input.contentType) ||
      ACCEPTED_VIDEO_TYPES[input.contentType] !== extension.toLowerCase()
    ) {
      throw new UnsupportedVideoFormatException();
    }
    if (input.sizeBytes > MAX_VIDEO_SIZE_BYTES) {
      throw new VideoTooLargeException();
    }

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) throw new Error(`User ${userId} has no channel`);

    const id = randomUUID();
    const storageKey = `videos/${id}/original`;
    const uploadId = await this.storage.createMultipartUpload(
      storageKey,
      input.contentType,
    );

    let video: Video;
    try {
      video = await this.insertWithPublicId({
        id,
        channel_id: channel.id,
        title: (
          input.title?.trim() ||
          input.filename.slice(0, -extension.length) ||
          input.filename
        ).slice(0, MAX_TITLE_LENGTH),
        original_filename: input.filename,
        content_type: input.contentType,
        size_bytes: input.sizeBytes,
        storage_key: storageKey,
        upload_id: uploadId,
      });
    } catch (error) {
      await this.storage.abortMultipartUpload(storageKey, uploadId);
      throw error;
    }

    return {
      video,
      partSize: UPLOAD_PART_SIZE_BYTES,
      partCount: this.partCount(video),
    };
  }

  async createPartUrls(
    userId: string,
    publicId: string,
    partNumbers: number[],
  ): Promise<{ parts: PartUploadUrl[]; expiresIn: number }> {
    const video = await this.findOwned(userId, publicId);
    const uploadId = video.upload_id;
    if (video.status !== VideoStatus.DRAFT || !uploadId) {
      throw new InvalidUploadStateException();
    }
    const partCount = this.partCount(video);
    if (partNumbers.some((number) => number < 1 || number > partCount)) {
      throw new InvalidPartNumberException();
    }

    const parts = await Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await this.storage.getPartUploadUrl(
          video.storage_key,
          uploadId,
          partNumber,
        ),
      })),
    );
    return { parts, expiresIn: this.storage.partUrlExpirationSeconds };
  }

  /**
   * Assembles the uploaded parts and queues the processing. Safe to repeat: an
   * already assembled upload is only published again.
   */
  async completeUpload(userId: string, publicId: string): Promise<Video> {
    const video = await this.findOwned(userId, publicId);

    if (video.status === VideoStatus.PROCESSING) {
      await this.publishOr(video, () => Promise.resolve());
      return video;
    }
    if (video.status !== VideoStatus.DRAFT) {
      throw new InvalidUploadStateException();
    }

    await this.assembleObject(video);
    await this.videos.update(
      { id: video.id, status: VideoStatus.DRAFT },
      { status: VideoStatus.PROCESSING, upload_id: null },
    );
    await this.publishOr(video, async () => {
      await this.videos.update(
        { id: video.id, status: VideoStatus.PROCESSING },
        { status: VideoStatus.DRAFT },
      );
    });
    return Object.assign(video, { status: VideoStatus.PROCESSING });
  }

  /** Processes a failed video again, without a new upload. */
  async reprocess(userId: string, publicId: string): Promise<Video> {
    const video = await this.findOwned(userId, publicId);
    const { affected } = await this.videos.update(
      { id: video.id, status: VideoStatus.ERROR },
      { status: VideoStatus.PROCESSING, error_reason: null },
    );
    if (!affected) throw new InvalidUploadStateException();

    await this.publishOr(video, async () => {
      await this.videos.update(
        { id: video.id, status: VideoStatus.PROCESSING },
        { status: VideoStatus.ERROR, error_reason: video.error_reason },
      );
    });
    return Object.assign(video, {
      status: VideoStatus.PROCESSING,
      error_reason: null,
    });
  }

  /** Ready videos are public; the other ones exist only for their owner. */
  async findVisible(
    userId: string | undefined,
    publicId: string,
  ): Promise<{ video: Video; isOwner: boolean }> {
    const video = await this.videos.findOne({
      where: { public_id: publicId },
      relations: ['channel'],
    });
    const isOwner = !!userId && video?.channel.user_id === userId;
    if (!video || (video.status !== VideoStatus.READY && !isOwner)) {
      throw new VideoNotFoundException();
    }
    return { video, isOwner };
  }

  async getThumbnailUrl(video: Video): Promise<string | null> {
    if (!video.thumbnail_key) return null;
    return this.storage.getDownloadUrl(video.thumbnail_key, {
      expiresInSeconds: this.storage.streamUrlExpirationSeconds,
    });
  }

  /** The storage answers Range requests on this URL. */
  async getStreamUrl(
    userId: string | undefined,
    publicId: string,
  ): Promise<string> {
    const video = await this.findReady(userId, publicId);
    return this.storage.getDownloadUrl(video.storage_key, {
      expiresInSeconds: this.storage.streamUrlExpirationSeconds,
    });
  }

  async getAttachmentUrl(
    userId: string | undefined,
    publicId: string,
  ): Promise<string> {
    const video = await this.findReady(userId, publicId);
    return this.storage.getDownloadUrl(video.storage_key, {
      expiresInSeconds: this.storage.streamUrlExpirationSeconds,
      downloadFilename: video.original_filename,
    });
  }

  private async findReady(
    userId: string | undefined,
    publicId: string,
  ): Promise<Video> {
    const { video } = await this.findVisible(userId, publicId);
    if (video.status !== VideoStatus.READY) throw new VideoNotReadyException();
    return video;
  }

  private async publishOr(
    video: Video,
    compensate: () => Promise<void>,
  ): Promise<void> {
    try {
      await this.publisher.publish(video.id);
    } catch (error) {
      this.logger.error(`Could not queue video ${video.id}`, error);
      await compensate();
      throw new ProcessingUnavailableException();
    }
  }

  private async assembleObject(video: Video): Promise<void> {
    const { storage_key: key, upload_id: uploadId } = video;
    if (uploadId) {
      try {
        const parts = await this.storage.listParts(key, uploadId);
        const total = parts.reduce((sum, part) => sum + part.size, 0);
        if (total !== video.size_bytes) throw new UploadSizeMismatchException();
        await this.storage.completeMultipartUpload(key, uploadId, parts);
        return;
      } catch (error) {
        const { name } = error as Error;
        // Every part but the last must have at least 5 MiB.
        if (name === 'EntityTooSmall') throw new UploadSizeMismatchException();
        // Already assembled by an earlier or concurrent call.
        if (name !== 'NoSuchUpload') throw error;
      }
    }
    if ((await this.storage.getObjectSize(key)) !== video.size_bytes) {
      throw new UploadSizeMismatchException();
    }
  }

  /** Videos of other users are reported as missing, so they stay hidden. */
  private async findOwned(userId: string, publicId: string): Promise<Video> {
    const video = await this.videos.findOne({
      where: { public_id: publicId },
      relations: ['channel'],
    });
    if (!video || video.channel.user_id !== userId) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  private partCount(video: Video): number {
    return Math.ceil(video.size_bytes / UPLOAD_PART_SIZE_BYTES);
  }

  private async insertWithPublicId(data: Partial<Video>): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.videos.save(
          this.videos.create({ ...data, public_id: generatePublicId() }),
        );
      } catch (error) {
        if (!isPublicIdCollision(error) || attempt >= MAX_PUBLIC_ID_ATTEMPTS) {
          throw error;
        }
      }
    }
  }
}
