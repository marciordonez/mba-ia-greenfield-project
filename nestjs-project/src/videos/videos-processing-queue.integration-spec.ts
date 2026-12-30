import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Job, Queue, Worker } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { cleanAllTables } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoProcessingPublisher } from './video-processing.publisher';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video processing queue (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideosService;
  let queue: Queue;
  let userId: string;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig],
        }),
        TypeOrmModule.forRoot({
          type: 'postgres',
          host: process.env.DB_HOST,
          port: Number(process.env.DB_PORT),
          username: process.env.DB_USERNAME,
          password: process.env.DB_PASSWORD,
          database: process.env.DB_NAME,
          entities: ALL_ENTITIES,
          synchronize: true,
        }),
        VideosModule,
      ],
    }).compile();
    await module.init();
    dataSource = module.get(DataSource);
    service = module.get(VideosService);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'owner@example.com', password: 'hash' });
    await dataSource
      .getRepository(Channel)
      .save({ name: 'owner', nickname: 'owner', user_id: user.id });
    userId = user.id;
  });

  async function uploadedDraft(): Promise<Video> {
    const { video } = await service.createUpload(userId, {
      filename: 'ferias.mp4',
      contentType: 'video/mp4',
      sizeBytes: 4,
    });
    const { parts } = await service.createPartUrls(
      userId,
      video.public_id,
      [1],
    );
    await fetch(parts[0].url, { method: 'PUT', body: 'data' });
    return video;
  }

  it('should queue one job per video, however many completions', async () => {
    const video = await uploadedDraft();

    await service.completeUpload(userId, video.public_id);
    await service.completeUpload(userId, video.public_id);

    const jobs = await queue.getJobs(['waiting']);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].id).toBe(video.id);
    expect(jobs[0].opts.attempts).toBe(3);
    const stored = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    expect(stored.status).toBe(VideoStatus.PROCESSING);
    expect(stored.upload_id).toBeNull();
  });

  it('should create a new job on reprocess even if the failed one exists', async () => {
    const video = await uploadedDraft();
    await service.completeUpload(userId, video.public_id);
    const worker = new Worker(
      VIDEO_PROCESSING_QUEUE,
      (job: Job) => Promise.reject(new Error(`fail ${job.id}`)),
      {
        connection: { host: queueConfig().host, port: queueConfig().port },
        prefix: queueConfig().prefix,
        autorun: false,
      },
    );
    const job = (await queue.getJob(video.id)) as Job;
    await job.remove();
    await queue.add(
      'process-video',
      { videoId: video.id },
      { jobId: video.id },
    );
    const failed = new Promise((resolve) => worker.once('failed', resolve));
    void worker.run();
    await failed;
    await worker.close();
    expect(await queue.getJobState(video.id)).toBe('failed');
    await dataSource
      .getRepository(Video)
      .update(video.id, { status: VideoStatus.ERROR });

    await service.reprocess(userId, video.public_id);

    expect(await queue.getJobState(video.id)).toBe('waiting');
  });

  it('should give up when the queue does not answer', async () => {
    // Never replies, like a hung Redis. A real client left pointing at a dead
    // server emits errors after the test and crashes the run.
    const hung = { getJob: () => new Promise(() => undefined) };

    await expect(
      new VideoProcessingPublisher(hung as never).publish('id'),
    ).rejects.toThrow('Timed out');
  });
});
