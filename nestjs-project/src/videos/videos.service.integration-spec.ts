import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { cleanAllTables } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { MAX_VIDEO_SIZE_BYTES } from './videos.constants';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideosService;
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
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'owner@example.com', password: 'hash' });
    await dataSource
      .getRepository(Channel)
      .save({ name: 'owner', nickname: 'owner', user_id: user.id });
    userId = user.id;
  });

  it('should persist a draft and sign URLs that accept the upload', async () => {
    const { video } = await service.createUpload(userId, {
      filename: 'ferias.mp4',
      contentType: 'video/mp4',
      sizeBytes: 4,
    });
    const {
      parts: [part],
    } = await service.createPartUrls(userId, video.public_id, [1]);
    const response = await fetch(part.url, { method: 'PUT', body: 'data' });

    expect(response.status).toBe(200);
    const stored = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    expect(stored).toMatchObject({
      status: VideoStatus.DRAFT,
      title: 'ferias',
      storage_key: `videos/${video.id}/original`,
      upload_id: expect.any(String) as string,
    });
  });

  it('should persist nothing for a file above the limit', async () => {
    await expect(
      service.createUpload(userId, {
        filename: 'big.mp4',
        contentType: 'video/mp4',
        sizeBytes: MAX_VIDEO_SIZE_BYTES + 1,
      }),
    ).rejects.toMatchObject({ errorCode: 'VIDEO_TOO_LARGE' });
    expect(await dataSource.getRepository(Video).count()).toBe(0);
  });

  it('should sign playback and download URLs that serve the file', async () => {
    const { video } = await service.createUpload(userId, {
      filename: 'ferias.mp4',
      contentType: 'video/mp4',
      sizeBytes: 4,
    });
    const {
      parts: [part],
    } = await service.createPartUrls(userId, video.public_id, [1]);
    await fetch(part.url, { method: 'PUT', body: 'data' });
    await service.completeUpload(userId, video.public_id);
    await dataSource
      .getRepository(Video)
      .update(video.id, { status: VideoStatus.READY });

    const stream = await fetch(
      await service.getStreamUrl(undefined, video.public_id),
      { headers: { Range: 'bytes=0-1' } },
    );
    const download = await fetch(
      await service.getAttachmentUrl(undefined, video.public_id),
    );

    expect(stream.status).toBe(206);
    expect(download.headers.get('content-disposition')).toContain('ferias.mp4');
    expect(await download.text()).toBe('data');
  });
});
