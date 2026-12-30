import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

/** Video processing process: consumes the queue, serves no HTTP. */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
}
void bootstrap();
