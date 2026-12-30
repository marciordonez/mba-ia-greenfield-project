---
libs:
  "@nestjs/bullmq":
    version: "^11.x"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-30T00:20:54-03:00"
  "bullmq":
    version: "^5.x"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-30T00:20:54-03:00"
  "@aws-sdk/client-s3":
    version: "^3.x"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-30T00:20:54-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.x"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-30T00:20:54-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-30T00:20:24-03:00"
---

# Library references — phase-03-videos

Trechos obtidos via Context7, limitados ao uso previsto nas TDs. Nenhuma destas bibliotecas está instalada ainda; confirmar as versões resolvidas no `package.json` após a instalação.

### @nestjs/bullmq

Usar a linha 11.x (a 12 é só ESM; o Jest do projeto é CommonJS).

```typescript
// raiz: configuração compartilhada da conexão
BullModule.forRootAsync({
  inject: [queueConfig.KEY],            // padrão registerAs do projeto
  useFactory: (config) => ({ connection: { host: config.host, port: config.port } }),
});
BullModule.registerQueue({ name: 'video-processing' });

// consumidor (somente no módulo do worker)
@Processor('video-processing')
export class VideoProcessor extends WorkerHost {
  async process(job: Job): Promise<void> { /* ... */ }
}

// produtor
constructor(@InjectQueue('video-processing') private readonly queue: Queue) {}
```

- A classe `@Processor` precisa estender `WorkerHost` e implementar `process`.
- `this.worker` só existe depois do registro (não usar no construtor).

### bullmq

- Retentativas: `queue.add(name, data, { attempts: 3, backoff: { type: 'exponential', delay: 1000 } })`. Sem `attempts` não há repetição.
- Falha definitiva: lançar `UnrecoverableError` move o job para `failed` sem novas tentativas.
- `jobId`: adicionar um job com um `jobId` que já existe é ignorado. Um job em `failed` continua existindo, então a rota de reprocessamento (TD-11) precisa removê-lo ou reexecutá-lo antes. Confirmar a chamada exata (`job.retry()` ou `job.remove()`) na implementação.

### @aws-sdk/client-s3

```typescript
const s3 = new S3Client({
  endpoint,                 // interno (API/worker) ou público (apenas para assinar)
  forcePathStyle: true,     // necessário para MinIO
  region,
  credentials: { accessKeyId, secretAccessKey },
  requestChecksumCalculation: 'WHEN_REQUIRED',
});
```

- Multipart: `CreateMultipartUploadCommand` → `UploadPartCommand` (assinado) → `ListPartsCommand` (paginado por `PartNumberMarker`) → `CompleteMultipartUploadCommand`; cancelar com `AbortMultipartUploadCommand`.
- O padrão do SDK é `WHEN_SUPPORTED`, que acrescenta checksum CRC32 automaticamente. Para URLs pré-assinadas usadas por cliente HTTP comum contra MinIO, usar `WHEN_REQUIRED` e validar no primeiro teste de upload.

### @aws-sdk/s3-request-presigner

```typescript
const url = await getSignedUrl(s3Public, new GetObjectCommand({ Bucket, Key, ResponseContentDisposition }), { expiresIn });
```

- `expiresIn` padrão: 900 s; máximo: 7 dias (604800 s).
- `ResponseContentDisposition` só é garantido pela documentação em respostas `200`; verificar no `206` (TD-09).
- A assinatura inclui o host: assinar com o endereço público para URLs entregues ao cliente.
