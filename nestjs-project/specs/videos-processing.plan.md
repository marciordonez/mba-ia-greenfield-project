---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.10
target_file: nestjs-project/test/videos-processing.e2e-spec.ts
---

# POST upload-completion e processing-jobs — Test Plan

## Application Overview

Conclusão do envio em partes, que publica o job de processamento, e reprocessamento de um vídeo que terminou em erro.

## Test Scenarios

### 1. Conclusão do envio

**Setup:** subir o `AppModule` com o `ValidationPipe` e os filtros do `main.ts`; `beforeEach` limpa tabelas, throttler e a fila de teste; usuários A e B logados. Banco, Redis e MinIO reais, com prefixo de fila de teste para o `video-worker` não consumir os jobs. Helper: criar o rascunho de A e enviar a parte única com `PUT`, com bytes somando `size_bytes`.

#### 1.1. conclui-e-publica-o-processamento

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. A chama POST /videos/{publicId}/upload-completion depois de enviar a parte
    - expect: 202 com `public_id` e `status: "processing"`
    - expect: a fila `video-processing` tem um job com `jobId` igual ao `id` do vídeo

#### 1.2. repetir-nao-duplica

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. A chama a conclusão duas vezes seguidas
    - expect: ambas retornam 202 e a fila mantém um único job

#### 1.3. recusa-envio-incompleto

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. Enviar menos bytes que `size_bytes` e A chamar a conclusão
    - expect: 409 com `error: "UPLOAD_SIZE_MISMATCH"`, status continua `draft` e a fila fica vazia

#### 1.4. recusa-video-pronto

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. Gravar `status: "ready"` no banco e A chamar a conclusão
    - expect: 409 com `error: "INVALID_UPLOAD_STATE"`

#### 1.5. recusa-quem-nao-e-dono

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. B chama a conclusão no vídeo de A
    - expect: 404 com `error: "VIDEO_NOT_FOUND"`
  2. Chamar sem token
    - expect: 401

### 2. Reprocessamento

**Setup:** o mesmo do grupo 1, com o envio concluído e `status: "error"` gravado no banco.

#### 2.1. reprocessa-video-com-erro

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. A chama POST /videos/{publicId}/processing-jobs
    - expect: 202 com `status: "processing"` e um job na fila com o `id` do vídeo

#### 2.2. recusa-outro-status

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. Gravar `status: "ready"` e A chamar a rota
    - expect: 409 com `error: "INVALID_UPLOAD_STATE"`

#### 2.3. recusa-quem-nao-e-dono

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. B chama a rota no vídeo de A
    - expect: 404 com `error: "VIDEO_NOT_FOUND"`
