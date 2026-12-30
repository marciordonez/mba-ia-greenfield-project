import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';

export interface ErrorBody {
  error: string;
}

export interface CreatedBody {
  public_id: string;
  status: string;
  upload: { part_size: number; part_count: number };
}

export interface PartUrlsBody {
  parts: { part_number: number; url: string }[];
  expires_in: number;
}

export async function createApp() {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app: INestApplication<App> = moduleFixture.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();

  const dataSource = moduleFixture.get(DataSource);
  const throttler =
    moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  const videos = dataSource.getRepository(Video);

  async function reset(): Promise<void> {
    await cleanAllTables(dataSource);
    throttler.storage.clear();
  }

  async function login(email: string): Promise<string> {
    const password = 'password123';
    let token = '';
    jest
      .spyOn(app.get(AuthService)['mailService'], 'sendConfirmationEmail')
      .mockImplementationOnce((_email: string, _name: string, t: string) => {
        token = t;
        return Promise.resolve();
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password });
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token });
    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password });
    return (response.body as { access_token: string }).access_token;
  }

  const post = (path: string, token?: string) => {
    const call = request(app.getHttpServer()).post(path);
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  };

  const get = (path: string, token?: string) => {
    const call = request(app.getHttpServer()).get(path);
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  };

  async function createDraft(
    token: string,
    body: Record<string, unknown> = {},
  ): Promise<CreatedBody> {
    const response = await post('/videos', token)
      .send({
        filename: 'ferias.mp4',
        content_type: 'video/mp4',
        size_bytes: 1024,
        ...body,
      })
      .expect(201);
    return response.body as CreatedBody;
  }

  /** Sends the single part of a small draft straight to storage. */
  async function sendPart(
    token: string,
    publicId: string,
    content: Buffer,
  ): Promise<number> {
    const response = await post(`/videos/${publicId}/upload-part-urls`, token)
      .send({ part_numbers: [1] })
      .expect(200);
    const { parts } = response.body as PartUrlsBody;
    const upload = await fetch(parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(content),
    });
    return upload.status;
  }

  return { app, videos, reset, login, post, get, createDraft, sendPart };
}

export type TestContext = Awaited<ReturnType<typeof createApp>>;
