---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-30T00:21:06-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-30T00:20:54-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-30T00:20:24-03:00"
  docs/project-plan.md: "2026-12-04T22:03:45-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-04T22:03:45-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-04T22:03:45-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-04T22:03:45-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-04T22:03:45-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-04T22:03:39-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar, no `nestjs-project`, o upload de vídeos de até 10GB direto ao armazenamento de arquivos, com pré-cadastro como rascunho, processamento automático em segundo plano (duração, metadados e thumbnail), URL única por vídeo, reprodução via streaming e download.

---

## Step Implementations

### SI-03.1 — Infra: subir storage e fila e instalar FFmpeg

**Description:** Prepara os serviços e programas que a fase usa (MinIO, Redis, FFmpeg e bibliotecas).

**Technical actions:**

1. Adicionar ao `nestjs-project/compose.yaml` o serviço `minio` (`cgr.dev/chainguard/minio` fixado por digest, volume nomeado, porta de host `${S3_HOST_PORT:-9000}`) (per `phase-03-videos/TD-05`)
2. Adicionar o serviço `redis` com volume nomeado e healthcheck, e incluir `minio` e `redis` no `depends_on` de `nestjs-api` (per `phase-03-videos/TD-01`)
3. Instalar `ffmpeg` via `apt` no `Dockerfile.dev` (per `phase-03-videos/TD-06`)
4. Instalar no container `@nestjs/bullmq@^11`, `bullmq@^5`, `@aws-sdk/client-s3@^3` e `@aws-sdk/s3-request-presigner@^3` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-03`)

**Tests:** _(empty — Infra)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` deixa `db`, `mailpit`, `minio`, `redis` e `nestjs-api` em execução
- `docker compose exec nestjs-api ffprobe -version` e `ffmpeg -version` respondem com código 0
- Os dados do `minio` permanecem após `docker compose restart minio`

---

### SI-03.2 — Configurar storage e fila

**Description:** Declara e valida as variáveis de ambiente novas, no padrão de configuração da Fase 01.

**Technical actions:**

1. Criar `src/config/storage.config.ts` com `registerAs`: endpoint interno, endpoint público, região, credenciais, bucket e validades das URLs (per `phase-01-configuracao-base/TD-03`, `phase-03-videos/TD-04`)
2. Criar `src/config/queue.config.ts`: host, porta e prefixo da fila (per `phase-03-videos/TD-01`)
3. Acrescentar as chaves ao `env.validation.ts` (Joi), ao `.env.example` e ao `load` do `ConfigModule` (per `phase-01-configuracao-base/TD-02`)
4. Criar a configuração de ambiente de teste: bucket e prefixo de fila próprios, e endpoint público igual ao interno, pois os testes rodam dentro do container (per `phase-03-videos/TD-13`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `env.validation` | Unit: chaves novas, padrões e obrigatórias | `src/config/env.validation.spec.ts` |

**Dependencies:** SI-03.1 — os serviços precisam existir

**Acceptance criteria:**

- A aplicação não inicia sem as credenciais do storage, e o erro cita a variável ausente
- Com o `.env.example` copiado para `.env`, a aplicação inicia sem erro de validação
- Os testes usam bucket e prefixo de fila diferentes dos de desenvolvimento, para o worker local não consumir jobs de teste

---

### SI-03.3 — Criar entidade e migration de vídeo

**Description:** Persiste o vídeo com status, identificador público e metadados.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` conforme `### Data Model` (per `phase-03-videos/TD-08`, `phase-03-videos/TD-11`)
2. Declarar a relação `Channel` 1—N `Video` na entidade de canal
3. Gerar a migration da tabela `videos` e do enum de status
4. Criar `src/videos/videos.module.ts` com `TypeOrmModule.forFeature([Video])` e registrá-lo no `AppModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: constraints, defaults, relação | `src/videos/entities/video.entity.integration-spec.ts` |
| migrations | Integration: aplica e reverte (suíte existente, atualizar limpeza do enum) | `src/database/migrations.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- Inserir um vídeo sem status grava `draft`
- Inserir um `public_id` repetido falha por violação de unicidade
- Inserir um `channel_id` inexistente falha por violação de chave estrangeira
- `migration:run` seguido de `migration:revert` volta ao esquema anterior sem sobras

---

### SI-03.4 — Implementar o serviço de storage

**Description:** Concentra o acesso ao armazenamento S3: envio em partes, URLs assinadas e objetos.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` e `storage.service.ts` com um cliente S3 interno e um público, só para assinar (`forcePathStyle`, `requestChecksumCalculation: 'WHEN_REQUIRED'`) (per `phase-03-videos/TD-04`)
2. Implementar criação do bucket privado, se não existir, na inicialização
3. Implementar o multipart: criar, assinar partes, listar partes (paginado), concluir e abortar (per `phase-03-videos/TD-03`)
4. Implementar URL assinada de leitura (com `Content-Disposition` opcional), gravação de objeto e consulta de existência
5. Verificar no storage real a limpeza de uploads abandonados e o `Content-Disposition` em resposta `206`, registrando o resultado e a correção aplicada se algum falhar (per `phase-03-videos/TD-03`, `phase-03-videos/TD-09`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration: MinIO real (multipart, URL assinada, Range, disposition) | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilação do módulo | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.2 — usa a configuração de storage

**Acceptance criteria:**

- Um arquivo enviado em duas partes por `PUT` nas URLs assinadas é concluído e lido com o mesmo conteúdo
- `GET` na URL assinada com `Range: bytes=0-99` retorna `206` com 100 bytes
- `GET` na URL de download retorna `Content-Disposition: attachment` com o nome do arquivo
- Acesso ao objeto sem assinatura retorna `403`
- As URLs para o cliente usam o endereço público e as do servidor usam o interno

---

### SI-03.5 — Identificar o usuário em rotas públicas

**Description:** Permite autenticação opcional para o dono ver o próprio vídeo ainda não pronto.

**Technical actions:**

1. Ajustar `JwtAuthGuard`: em rota `@Public()`, preencher `request.user` quando houver token válido; sem token ou com token inválido, seguir anônimo (per `phase-03-videos/TD-10`, `### Authorization Matrix`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `JwtAuthGuard` | Unit: JwtService real com config de teste | `src/auth/guards/jwt-auth.guard.spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- Rota pública com token válido recebe o usuário autenticado
- Rota pública sem token, ou com token inválido, responde normalmente como anônimo
- Rota protegida sem token continua retornando `401`

---

### SI-03.6 — Implementar o início do upload

**Description:** Regras de pré-cadastro como rascunho e emissão das URLs de envio.

**Technical actions:**

1. Criar as exceções de domínio do `### Error Catalog` (per `phase-02-auth/TD-07`)
2. Criar `src/videos/public-id.util.ts` (8 bytes aleatórios em base64url) com nova tentativa em conflito (per `phase-03-videos/TD-08`)
3. Criar `VideosService.createUpload`: validar formato e tamanho, resolver o canal do usuário (via `ChannelsService`), gravar `draft` com o título (padrão: nome do arquivo) e abrir o multipart (per `phase-03-videos/TD-03`)
4. Criar `VideosService.createPartUrls`: exigir dono e status `draft`, validar os números das partes e assinar (per `phase-03-videos/TD-03`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit: regras e ramificações (repo mockado) | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: banco e MinIO reais | `src/videos/videos.service.integration-spec.ts` |
| `public-id.util` | Unit: tamanho, alfabeto, unicidade | `src/videos/public-id.util.spec.ts` |

**Dependencies:** SI-03.3 (entidade) + SI-03.4 (storage)

**Acceptance criteria:**

- Criar um upload de 10737418240 bytes grava um `draft` e retorna 160 partes
- Um byte acima de 10 GiB lança `VIDEO_TOO_LARGE` sem gravar nada
- `content_type` ou extensão fora da lista lança `UNSUPPORTED_VIDEO_FORMAT` sem gravar nada
- Usuário que não é dono recebe `VIDEO_NOT_FOUND`
- Criar um upload sem `title` grava o nome do arquivo sem extensão como título
- Se abrir o multipart falhar, nenhum rascunho fica no banco

---

### SI-03.7 — Endpoints de início do upload

**Route:** POST /videos, POST /videos/{publicId}/upload-part-urls

**Test Specs:** see `nestjs-project/specs/videos-upload.plan.md`

**Authorization:** autenticado (criar); dono (URLs das partes)

**Description:** Expõe o pré-cadastro e as URLs de envio pela API.

**Technical actions:**

1. Criar os DTOs `create-video.dto.ts` e `create-part-urls.dto.ts` com `class-validator` (per `phase-02-auth/TD-06`)
2. Criar `VideosController` com `@ApiTags('videos')`, `@SkipThrottle()` e as duas rotas (per `### API Contracts`)
3. Documentar sucesso e cada erro com `ApiErrorEnvelope` e `@ApiBearerAuth('access-token')` (per `openapi-docs-nestjs/TD-01`)

**Tests:** _(empty — controller e DTOs são cobertos por E2E na spec do /plan-test-specs)_

**Dependencies:** SI-03.6 — usa o serviço de upload

**Acceptance criteria:**

- `POST /videos` com dados válidos retorna `201` com `public_id`, `status: "draft"` e `upload.part_count`
- `POST /videos` sem token retorna `401`
- `POST /videos` com campo ausente retorna `400` com `error: "VALIDATION_ERROR"`
- `POST /videos/{publicId}/upload-part-urls` com números válidos retorna `200` com uma URL por parte
- Mais de 10 chamadas por minuto às rotas de vídeo não retornam `429`

---

### SI-03.8 — Implementar o serviço de FFmpeg

**Description:** Lê metadados e gera a miniatura a partir de uma URL ou arquivo.

**Technical actions:**

1. Criar `src/video-processing/ffmpeg.service.ts`: `probe` com `ffprobe` em JSON, via `spawn` com argumentos em lista e tempo limite (per `phase-03-videos/TD-06`)
2. Implementar `extractThumbnail`: JPEG de um frame a 10% da duração (per `phase-03-videos/TD-06`)
3. Distinguir falha definitiva (não é vídeo) de falha temporária (rede, storage)
4. Confirmar a leitura por URL assinada sem download, com um MP4 cujo índice esteja no fim (per `phase-03-videos/TD-07`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `FfmpegService` | Integration: binários reais com vídeos gerados pelo próprio ffmpeg | `src/video-processing/ffmpeg.service.integration-spec.ts` |

**Dependencies:** SI-03.1 (binários) + SI-03.4 (URL assinada)

**Acceptance criteria:**

- Um vídeo de teste retorna duração, largura, altura, codecs e formato corretos
- Um vídeo sem áudio retorna `audio_codec` nulo sem erro
- Um arquivo de texto renomeado para `.mp4` gera falha definitiva
- A miniatura gerada é um JPEG válido com as dimensões do vídeo

---

### SI-03.9 — Concluir o upload e publicar o processamento

**Description:** Confere o envio, muda o status e coloca o vídeo na fila, inclusive no reprocessamento.

**Technical actions:**

1. Registrar `BullModule.forRootAsync` e a fila `video-processing` em um módulo de fila, sem consumidor na API (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`)
2. Implementar `VideosService.completeUpload`: conferir `ListParts` contra `size_bytes`, concluir o multipart e gravar `processing` (per `phase-03-videos/TD-03`)
3. Publicar com `jobId` = `videoId`, 3 tentativas e backoff exponencial; em falha, voltar a `draft`; repetição republica sem duplicar (per `phase-03-videos/TD-12`, `phase-03-videos/TD-11`)
4. Implementar `VideosService.reprocess`: só em `error`, remover o job anterior e publicar de novo (per `phase-03-videos/TD-11`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit: transições, falha da fila, repetição | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: Redis, MinIO e banco reais | `src/videos/videos-processing-queue.integration-spec.ts` |
| módulo de fila | Unit: compilação do módulo | `src/queue/queue.module.spec.ts` |

**Dependencies:** SI-03.6 — completa o upload iniciado

**Acceptance criteria:**

- Concluir um envio completo muda o status para `processing` e deixa um job com `jobId` igual ao `id` do vídeo
- Concluir duas vezes mantém um único job
- Partes que não somam `size_bytes` lançam `UPLOAD_SIZE_MISMATCH` e o envio segue aberto
- Com a fila indisponível, o status volta a `draft` e uma nova chamada conclui com sucesso
- Reprocessar um vídeo em `error` cria um job novo, mesmo existindo o job que falhou

---

### SI-03.10 — Endpoints de conclusão e reprocessamento

**Route:** POST /videos/{publicId}/upload-completion, POST /videos/{publicId}/processing-jobs

**Test Specs:** see `nestjs-project/specs/videos-processing.plan.md`

**Authorization:** dono

**Description:** Expõe a conclusão do envio e o reprocessamento.

**Technical actions:**

1. Adicionar as duas rotas ao `VideosController`, com `@HttpCode(202)` (per `### API Contracts`)
2. Documentar sucesso e erros no OpenAPI (per `openapi-docs-nestjs/TD-01`)

**Tests:** _(empty — controller coberto por E2E na spec do /plan-test-specs)_

**Dependencies:** SI-03.7 (controller) + SI-03.9 (serviço)

**Acceptance criteria:**

- `POST /videos/{publicId}/upload-completion` com envio completo retorna `202` com `status: "processing"`
- A mesma rota em vídeo `ready` retorna `409` com `error: "INVALID_UPLOAD_STATE"`
- `POST /videos/{publicId}/processing-jobs` em vídeo `error` retorna `202`; em outro status, `409`
- Usuário que não é dono recebe `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.11 — Criar o worker de processamento

**Description:** Processo separado que consome a fila e leva o vídeo a `ready` ou `error`.

**Technical actions:**

1. Criar `src/video-processing/video.processor.ts` (`@Processor`/`WorkerHost`) seguindo `### Events/Messages` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-11`)
2. Criar `src/worker.module.ts` e `src/worker.ts` com `createApplicationContext`, sem servidor HTTP (per `phase-03-videos/TD-02`)
3. Adicionar os scripts `start:worker` e `start:worker:dev` (este com `ts-node`, para não disputar a pasta `dist` com a API)
4. Adicionar o serviço `video-worker` ao Compose, com a mesma imagem e dependências de `db`, `redis` e `minio`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessor` | Unit: falha definitiva, temporária, última tentativa, repetição | `src/video-processing/video.processor.spec.ts` |
| `VideoProcessor` | Integration: fila, storage, banco e FFmpeg reais | `src/video-processing/video.processor.integration-spec.ts` |
| `WorkerModule` | Unit: compilação do módulo | `src/worker.module.spec.ts` |

**Dependencies:** SI-03.8 (FFmpeg) + SI-03.9 (fila)

**Acceptance criteria:**

- Um vídeo válido publicado na fila termina `ready`, com metadados e `thumbnail.jpg` no storage
- Um arquivo que não é vídeo termina `error` com `error_reason`, sem novas tentativas
- Uma falha temporária mantém `processing` e só vira `error` após a terceira tentativa
- Entregar o mesmo job duas vezes não altera um vídeo já `ready`
- `docker compose up -d` inicia `video-worker`, e a API continua respondendo durante um processamento

---

### SI-03.12 — Consultar, assistir e baixar vídeos

**Route:** GET /videos/{publicId}, GET /videos/{publicId}/stream, GET /videos/{publicId}/download

**Test Specs:** see `nestjs-project/specs/videos-playback.plan.md`

**Authorization:** anônimo quando `ready`; dono em qualquer status

**Description:** Entrega a URL única do vídeo, o streaming e o download.

**Technical actions:**

1. Implementar `VideosService.findVisible`: `ready` para qualquer um, demais status só ao dono (per `phase-03-videos/TD-10`)
2. Implementar as URLs de streaming e de download com o nome original (per `phase-03-videos/TD-09`)
3. Adicionar as três rotas `@Public()` ao controller: detalhe com `thumbnail_url`, e `302` para streaming e download (per `### API Contracts`)
4. Documentar as rotas no OpenAPI, sem `@ApiBearerAuth` (per `openapi-docs-nestjs/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit: matriz de visibilidade | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: banco e URLs no MinIO real | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.5 (login opcional) + SI-03.7 (controller) + SI-03.4 (storage)

**Acceptance criteria:**

- `GET /videos/{publicId}` anônimo em vídeo `ready` retorna `200` com metadados e `thumbnail_url`, sem `error_reason`
- O mesmo em vídeo não `ready` retorna `404` para anônimo e não dono, e `200` para o dono
- `GET /videos/{publicId}/stream` retorna `302`, e seguir o destino com `Range` retorna `206`
- `GET /videos/{publicId}/download` retorna `302` para uma URL que baixa o arquivo como anexo
- Stream ou download de vídeo não pronto pelo dono retorna `409` com `error: "VIDEO_NOT_READY"`

---

### SI-03.13 — Atualizar a documentação do projeto

**Description:** Deixa a documentação coerente com o que foi implementado.

**Technical actions:**

1. Exportar o `openapi.json` com as rotas de vídeo (per `openapi-docs-nestjs/TD-02`)
2. Atualizar `CLAUDE.md` (raiz) e `nestjs-project/CLAUDE.md`: fila definida, serviços novos, worker e comandos
3. Atualizar o diagrama de arquitetura com BullMQ/Redis no lugar de "TBD" (per `phase-03-videos/TD-01`)
4. Atualizar o guia de testes (`references/external-systems.md`): storage S3 real no lugar do sistema de arquivos (per `phase-03-videos/TD-13`)
5. Documentar no README como enviar, assistir e baixar um vídeo pela API

**Tests:** _(empty — somente documentação)_

**Dependencies:** SI-03.10, SI-03.11, SI-03.12 — documenta o resultado

**Acceptance criteria:**

- `openapi.json` contém as sete rotas de vídeo
- Seguindo apenas o README, um vídeo é enviado, processado, assistido e baixado
- Nenhum documento atualizado ainda descreve a fila como "TBD"

---

## Technical Specifications

### Data Model

#### Video (`videos`)

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated |
| channel_id | uuid | FK `channels.id`, not null, on delete cascade |
| public_id | varchar(11) | unique, not null (per phase-03-videos/TD-08) |
| status | enum `draft` \| `processing` \| `ready` \| `error` | not null, default `draft` (per phase-03-videos/TD-11) |
| title | varchar(255) | not null — informado no pré-cadastro; padrão: nome do arquivo sem extensão |
| original_filename | varchar(255) | not null |
| content_type | varchar(100) | not null |
| size_bytes | bigint | not null |
| storage_key | varchar(255) | not null — `videos/{id}/original` (per phase-03-videos/TD-04) |
| upload_id | varchar(255) | nullable — id do multipart, limpo após a conclusão |
| thumbnail_key | varchar(255) | nullable — `videos/{id}/thumbnail.jpg` |
| duration_seconds | numeric(10,3) | nullable |
| width | integer | nullable |
| height | integer | nullable |
| video_codec | varchar(50) | nullable |
| audio_codec | varchar(50) | nullable (vídeo pode não ter áudio) |
| container_format | varchar(100) | nullable |
| error_reason | varchar(500) | nullable |
| created_at | timestamp | default now() |
| updated_at | timestamp | default now() |

**Relations:** `Channel` has many `Video` (one-to-many)
**Indexes:** unique on `public_id`; index on `channel_id`
**Notes:** as chaves de storage usam o `id` interno; a URL pública usa o `public_id`. O `title` é exigido pelo enunciado do desafio na persistência; editá-lo, assim como descrição e visibilidade, pertence à Fase 04.

### API Contracts

Todas as rotas documentadas com `@nestjs/swagger` e erros no envelope `{ statusCode, error, message }`. O `ThrottlerGuard` atual está registrado como `APP_GUARD` (vale para a aplicação inteira, 10 req/min), embora phase-02-auth/TD-08 restrinja o limite ao módulo de auth; o `VideosController` usa `@SkipThrottle()`.

#### POST /videos (SI-03.7)

Pré-cadastra o vídeo como rascunho e abre o envio em partes (per phase-03-videos/TD-03).

**Request headers:**
- Authorization: Bearer {access_token}
- Content-Type: application/json

**Request body:**
- filename: string, required — max 255
- title: string, optional — max 255; padrão: nome do arquivo sem extensão
- content_type: string, required — `video/mp4`, `video/quicktime`, `video/webm` ou `video/x-matroska`
- size_bytes: integer, required — min 1, máximo 10737418240 (10 GiB)

**Response 201:**
- public_id: string (11)
- status: `draft`
- upload: { part_size: 67108864, part_count: number }

**Error responses:**
- 413 VIDEO_TOO_LARGE
- 415 UNSUPPORTED_VIDEO_FORMAT: tipo fora da lista, ou extensão do nome incompatível
- 400 VALIDATION_ERROR
- 401: sem token válido

---

#### POST /videos/{publicId}/upload-part-urls (SI-03.7)

**Request body:**
- part_numbers: integer[], required — 1 a 100 itens, sem repetição, cada um entre 1 e `part_count`

**Response 200:**
- parts: [{ part_number: number, url: string }] — URLs assinadas com o endereço público; o cliente envia cada parte com `PUT`
- expires_in: number (segundos; curto, configurável, padrão 3600)

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 INVALID_UPLOAD_STATE: vídeo fora de `draft`
- 400 VALIDATION_ERROR
- 401

---

#### POST /videos/{publicId}/upload-completion (SI-03.10)

Confere as partes no storage (`ListParts`), conclui o multipart, muda o status para `processing` e publica o job. Sem corpo. Pode ser repetida com segurança (per phase-03-videos/TD-12): se o multipart já foi concluído, apenas republica o job.

**Response 202:**
- public_id: string
- status: `processing`

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 INVALID_UPLOAD_STATE: status `ready` ou `error`
- 409 UPLOAD_SIZE_MISMATCH: soma das partes diferente de `size_bytes`; o envio continua aberto para reenvio
- 503 PROCESSING_UNAVAILABLE: falha ao publicar o job; o status volta para `draft`
- 401

---

#### POST /videos/{publicId}/processing-jobs (SI-03.10)

Reprocessa um vídeo em `error` sem reenviar o arquivo (per phase-03-videos/TD-11). Remove o job anterior de mesmo `jobId` antes de publicar.

**Response 202:**
- public_id: string
- status: `processing`

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 INVALID_UPLOAD_STATE: status diferente de `error`
- 503 PROCESSING_UNAVAILABLE: o status permanece `error`
- 401

---

#### GET /videos/{publicId} (SI-03.12)

**Request headers:**
- Authorization: Bearer {access_token} — opcional quando o vídeo está `ready`

**Response 200:**
- public_id, title, status, original_filename, content_type: string
- size_bytes: number
- duration_seconds, width, height: number | null
- video_codec, audio_codec, container_format: string | null
- thumbnail_url: string | null — URL assinada
- error_reason: string | null — somente para o dono
- created_at: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND: inexistente, ou não `ready` para quem não é o dono

---

#### GET /videos/{publicId}/stream (SI-03.12)

**Response 302:** `Location` = URL assinada do original (validade 6h, configurável). O storage atende o cabeçalho `Range` com `206 Partial Content` (per phase-03-videos/TD-09).

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_READY: somente para o dono

---

#### GET /videos/{publicId}/download (SI-03.12)

**Response 302:** `Location` = URL assinada com `Content-Disposition: attachment` e o nome original do arquivo.

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_READY: somente para o dono

---

#### Validation Rules — upload

- Formatos aceitos: MP4, MOV, WebM e MKV (per phase-03-videos/TD-03).
- Formato e tamanho máximo são regras de domínio verificadas no service (códigos 415 e 413); o DTO valida apenas presença e tipo.
- O conteúdo real do arquivo é verificado pelo ffprobe no worker; arquivo que não é vídeo termina em `error`.

### Authorization Matrix

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✗ | ✓ (no próprio canal) | ✓ |
| POST /videos/{publicId}/upload-part-urls | ✗ | ✗ | ✓ |
| POST /videos/{publicId}/upload-completion | ✗ | ✗ | ✓ |
| POST /videos/{publicId}/processing-jobs | ✗ | ✗ | ✓ |
| GET /videos/{publicId} | ✓ se `ready` | ✓ se `ready` | ✓ |
| GET /videos/{publicId}/stream | ✓ se `ready` | ✓ se `ready` | ✓ se `ready` |
| GET /videos/{publicId}/download | ✓ se `ready` | ✓ se `ready` | ✓ se `ready` |

"Owner" é o usuário dono do canal do vídeo. Negação a usuário autenticado que não é dono responde 404, para não revelar que o vídeo existe (per phase-03-videos/TD-10).

**Autenticação opcional:** as três rotas `GET` são `@Public()`, mas o `JwtAuthGuard` atual não identifica o usuário em rotas públicas. O guard passa a preencher `request.user` quando um token válido for enviado a uma rota pública; token ausente ou inválido segue como anônimo.

### Error Catalog

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | Vídeo inexistente ou sem permissão de ver |
| VIDEO_TOO_LARGE | 413 | `size_bytes` acima de 10 GiB |
| UNSUPPORTED_VIDEO_FORMAT | 415 | Tipo ou extensão fora de MP4, MOV, WebM, MKV |
| INVALID_UPLOAD_STATE | 409 | Operação incompatível com o status atual |
| UPLOAD_SIZE_MISMATCH | 409 | Partes enviadas não somam o tamanho declarado |
| VIDEO_NOT_READY | 409 | Dono pede stream ou download antes de `ready` |
| PROCESSING_UNAVAILABLE | 503 | Fila indisponível ao publicar o job |

Formato da resposta herdado de phase-02-auth/TD-07; cada erro é uma subclasse de `DomainException`.

### Events/Messages

#### process-video (fila `video-processing`)

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideosService` na API (per `phase-03-videos/TD-12`)
**Consumer:** `VideoProcessor`, somente no processo do worker (per `phase-03-videos/TD-02`)
**Trigger:** conclusão do upload ou pedido de reprocessamento
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-01`); `jobId` = `videoId`; 3 tentativas com backoff exponencial (per `phase-03-videos/TD-11`)

**Processamento:** o worker assina uma URL interna do original, lê os metadados com ffprobe, gera um JPEG a 10% da duração com ffmpeg, grava o thumbnail no storage e marca `ready` (per phase-03-videos/TD-06 e TD-07). Arquivo sem trilha de vídeo ou ilegível é falha definitiva (`UnrecoverableError` → `error`, sem novas tentativas). Falha temporária mantém `processing` entre as tentativas e só passa a `error` na última. Reexecutar o mesmo job não duplica efeitos: as chaves de storage são fixas e um vídeo já `ready` é ignorado.

---

<!-- phase-a-complete -->

## Dependency Map

```
SI-03.1 (raiz)
└── SI-03.2 — configuração dos serviços
    └── SI-03.4 — storage
        ├── SI-03.6 — início do upload (também depende de SI-03.3)
        │   ├── SI-03.7 — endpoints de início
        │   └── SI-03.9 — conclusão e fila
        │       └── SI-03.10 — endpoints de conclusão (também depende de SI-03.7)
        └── SI-03.8 — FFmpeg (também depende de SI-03.1)
            └── SI-03.11 — worker (também depende de SI-03.9)
SI-03.3 (raiz) — entidade de vídeo
SI-03.5 (raiz) — login opcional
SI-03.12 — consulta, streaming e download (depende de SI-03.4, SI-03.5, SI-03.7)
SI-03.13 — documentação (depende de SI-03.10, SI-03.11, SI-03.12)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: subir storage e fila e instalar FFmpeg
- [ ] SI-03.2 — Configurar storage e fila
- [ ] SI-03.3 — Criar entidade e migration de vídeo
- [ ] SI-03.4 — Implementar o serviço de storage
- [ ] SI-03.5 — Identificar o usuário em rotas públicas
- [ ] SI-03.6 — Implementar o início do upload
- [ ] SI-03.7 — Endpoints de início do upload
- [ ] SI-03.8 — Implementar o serviço de FFmpeg
- [ ] SI-03.9 — Concluir o upload e publicar o processamento
- [ ] SI-03.10 — Endpoints de conclusão e reprocessamento
- [ ] SI-03.11 — Criar o worker de processamento
- [ ] SI-03.12 — Consultar, assistir e baixar vídeos
- [ ] SI-03.13 — Atualizar a documentação do projeto

**Full test suites** (dentro do container):

- [ ] Testes unitários e de integração passam (`cd nestjs-project && docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] Testes E2E passam (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Verificação de tipos passa (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passa (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] O projeto compila (`cd nestjs-project && docker compose exec nestjs-api npm run build`)
