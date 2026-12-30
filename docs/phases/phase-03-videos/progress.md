# phase-03-videos — Progress

**Status:** completed
**SIs:** 13/13 completed

### SI-03.1 — Infra: subir storage e fila e instalar FFmpeg
- **Status:** completed
- **Tests:** no tests
- **Observations:**
  - `S3_HOST_PORT=23900` no `.env` local (o Windows desta máquina reserva a porta 9000); o padrão do Compose continua 9000.
  - MinIO e Redis sobem com as credenciais padrão de desenvolvimento; as variáveis entram no `.env.example` na SI-03.2.

### SI-03.2 — Configurar storage e fila
- **Status:** completed
- **Tests:** 8 passing
- **Observations:** 
  - Testes usam bucket e prefixo de fila prÃ³prios via `src/test/test-env.ts`, carregado pelos dois arquivos de configuraÃ§Ã£o do Jest.

### SI-03.3 — Criar entidade e migration de vídeo
- **Status:** completed
- **Tests:** 152 passing (suÃ­te unitÃ¡ria e de integraÃ§Ã£o completa)
- **Observations:** 
  - `Channel.videos` obrigou a incluir `Video` na lista de entidades dos testes existentes.

### SI-03.4 — Implementar o serviço de storage
- **Status:** completed
- **Tests:** 7 passing
- **Observations:** 
  - O MinIO recusa a regra de ciclo de vida `AbortIncompleteMultipartUpload`; a limpeza usa o mecanismo prÃ³prio dele (`MINIO_API_STALE_UPLOADS_EXPIRY=24h`, no Compose).
  - `Content-Disposition` confirmado nas respostas 200 e 206 do MinIO.

### SI-03.5 — Identificar o usuário em rotas públicas
- **Status:** completed
- **Tests:** passing
- **Observations:** none

### SI-03.6 — Implementar o início do upload
- **Status:** completed
- **Tests:** passing
- **Observations:** 
  - O multipart Ã© aberto antes de gravar o rascunho; se a gravaÃ§Ã£o falhar, o multipart Ã© abortado.

### SI-03.7 — Endpoints de início do upload
- **Status:** completed
- **Tests:** 12 e2e passing (`test/videos-upload.e2e-spec.ts`)
- **Observations:** 
  - Helpers compartilhados dos testes e2e de vÃ­deo em `test/videos.helpers.ts`.

### SI-03.8 — Implementar o serviço de FFmpeg
- **Status:** completed
- **Tests:** 7 passing
- **Observations:** 
  - SÃ³ os demuxers MP4/MOV e MKV/WebM sÃ£o aceitos (`-format_whitelist`), para um arquivo enviado nÃ£o fazer o FFmpeg acessar outros endereÃ§os.
  - Leitura por partes confirmada: com o Ã­ndice no fim do arquivo, o ffprobe pede o trecho final por `Range`.

### SI-03.9 — Concluir o upload e publicar o processamento
- **Status:** completed
- **Tests:** passing (unit + integraÃ§Ã£o com Redis, MinIO e banco reais)
- **Observations:** 
  - A publicaÃ§Ã£o fica em `VideoProcessingPublisher`, com limite de 5s para responder 503 quando o Redis nÃ£o responde.
  - Antes de publicar, um job antigo concluÃ­do ou falho com o mesmo `jobId` Ã© removido.

### SI-03.10 — Endpoints de conclusão e reprocessamento
- **Status:** completed
- **Tests:** 8 e2e passing (`test/videos-processing.e2e-spec.ts`)
- **Observations:** none

### SI-03.11 — Criar o worker de processamento
- **Status:** completed
- **Tests:** unit, integration (real queue/storage/db/ffmpeg) and module compilation passing
- **Observations:** 
  - Database connection options moved to `src/database/typeorm.options.ts`, shared by the API and the worker.
  - `start:worker:dev` runs through ts-node and takes about a minute to boot in Docker.

### SI-03.12 — Consultar, assistir e baixar vídeos
- **Status:** completed
- **Tests:** unit + integration 36 passing, e2e 7 passing (`test/videos-playback.e2e-spec.ts`)
- **Observations:** none

### SI-03.13 — Atualizar a documentação do projeto
- **Status:** completed
- **Tests:** no tests (documentation only)
- **Observations:** 
  - The README walkthrough was not executed literally against a running dev server; the same flow is covered by the e2e tests.
