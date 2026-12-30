import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { QueueModule } from '../queue/queue.module';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideoProcessingPublisher } from '../videos/video-processing.publisher';
import { WorkerModule } from '../worker.module';
import { FfmpegService } from './ffmpeg.service';

describe('VideoProcessor (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let storage: StorageService;
  let publisher: VideoProcessingPublisher;
  let queue: Queue;
  let sample: Buffer;
  let channelId: string;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'processor-'));
    const path = join(dir, 'sample.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=320x240:rate=25:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      path,
    ]);
    sample = readFileSync(path);

    module = await Test.createTestingModule({
      imports: [WorkerModule, QueueModule],
      providers: [VideoProcessingPublisher],
    }).compile();
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    await queue.obliterate({ force: true });
    await module.init();
    dataSource = module.get(DataSource);
    storage = module.get(StorageService);
    publisher = module.get(VideoProcessingPublisher);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'worker@example.com', password: 'hash' });
    ({ id: channelId } = await dataSource
      .getRepository(Channel)
      .save({ name: 'worker', nickname: 'worker', user_id: user.id }));
  });

  async function processingVideo(content: Buffer): Promise<Video> {
    const video = await dataSource.getRepository(Video).save({
      channel_id: channelId,
      public_id: 'abcdefghijk',
      title: 'sample',
      original_filename: 'sample.mp4',
      content_type: 'video/mp4',
      size_bytes: content.length,
      storage_key: `test/${Date.now()}`,
      status: VideoStatus.PROCESSING,
    });
    await storage.putObject(video.storage_key, content, 'video/mp4');
    return video;
  }

  async function settled(id: string): Promise<Video> {
    for (;;) {
      const video = await dataSource.getRepository(Video).findOneByOrFail({
        id,
      });
      if (video.status !== VideoStatus.PROCESSING) return video;
      await new Promise((done) => setTimeout(done, 200));
    }
  }

  it('should take a video to ready with metadata and thumbnail', async () => {
    const { id } = await processingVideo(sample);

    await publisher.publish(id);
    const video = await settled(id);

    expect(video).toMatchObject({
      status: VideoStatus.READY,
      width: 320,
      height: 240,
      video_codec: 'h264',
      audio_codec: null,
      thumbnail_key: `videos/${id}/thumbnail.jpg`,
    });
    expect(video.duration_seconds).toBeCloseTo(2, 0);
    expect(
      await storage.getObjectSize(video.thumbnail_key as string),
    ).toBeGreaterThan(0);
  });

  it('should mark a text file as error without retrying', async () => {
    const probe = jest.spyOn(module.get(FfmpegService), 'probe');
    const { id } = await processingVideo(Buffer.from('not a video\n'));

    await publisher.publish(id);
    const video = await settled(id);

    expect(video.status).toBe(VideoStatus.ERROR);
    expect(video.error_reason).toBe('The file is not a readable video');
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('should only give up after the third temporary failure', async () => {
    const probe = jest
      .spyOn(module.get(FfmpegService), 'probe')
      .mockRejectedValue(new Error('storage unreachable'));
    const { id } = await processingVideo(sample);

    await publisher.publish(id);
    const video = await settled(id);

    expect(video.status).toBe(VideoStatus.ERROR);
    expect(probe).toHaveBeenCalledTimes(3);
  });
});
