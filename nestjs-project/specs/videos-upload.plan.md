---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: nestjs-project/test/videos-upload.e2e-spec.ts
---

# POST /videos e POST /videos/{publicId}/upload-part-urls — Test Plan

## Application Overview

Pré-cadastro do vídeo como rascunho e entrega das URLs assinadas para o envio em partes direto ao storage. O arquivo não passa pela API.

## Test Scenarios

### 1. Pré-cadastro

**Setup:** subir o `AppModule` com o `ValidationPipe` e os filtros do `main.ts`; `beforeEach` limpa as tabelas (incluindo `videos`) e o storage do throttler; usuário A registrado, confirmado e logado. Banco, Redis e MinIO reais.

#### 1.1. cria-rascunho

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. POST /videos com token de A e body `{ filename: "ferias.mp4", title: "Minhas férias", content_type: "video/mp4", size_bytes: 1024 }`
    - expect: 201 com `public_id` de 11 caracteres, `status: "draft"`, `upload.part_size: 67108864`, `upload.part_count: 1`
    - expect: o banco tem o vídeo no canal de A, com `title: "Minhas férias"`

#### 1.2. titulo-padrao-vem-do-nome-do-arquivo

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. POST /videos com token de A, `filename: "ferias.mp4"`, sem `title`
    - expect: 201 e o banco com `title: "ferias"`

#### 1.3. aceita-exatamente-10-gib

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. POST /videos com `size_bytes: 10737418240`
    - expect: 201 com `upload.part_count: 160`

#### 1.4. recusa-sem-token

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. POST /videos com body válido e sem `Authorization`
    - expect: 401 e nenhum registro em `videos`

#### 1.5. recusa-campo-ausente

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. POST /videos com token e body sem `filename`
    - expect: 400 com `error: "VALIDATION_ERROR"`

#### 1.6. recusa-arquivo-grande-demais

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. POST /videos com `size_bytes: 10737418241`
    - expect: 413 com `error: "VIDEO_TOO_LARGE"` e nenhum registro em `videos`

#### 1.7. recusa-formato-nao-aceito

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. POST /videos com `filename: "foto.png"` e `content_type: "image/png"`
    - expect: 415 com `error: "UNSUPPORTED_VIDEO_FORMAT"` e nenhum registro em `videos`

#### 1.8. nao-aplica-limite-de-requisicoes

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. Chamar POST /videos 11 vezes seguidas com body válido, sem limpar o throttler entre elas
    - expect: todas retornam 201; nenhuma retorna 429

### 2. URLs das partes

**Setup:** o mesmo do grupo 1, mais um rascunho criado por A.

#### 2.1. entrega-uma-url-por-parte

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. POST /videos/{publicId}/upload-part-urls com token de A e `{ part_numbers: [1] }`
    - expect: 200 com `parts` de um item (`part_number: 1`, `url`) e `expires_in` numérico
  2. Enviar os bytes com `PUT` para a `url` recebida
    - expect: o storage responde 200

#### 2.2. recusa-usuario-que-nao-e-dono

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. Usuário B chama a rota no rascunho de A
    - expect: 404 com `error: "VIDEO_NOT_FOUND"`

#### 2.3. recusa-parte-fora-do-intervalo

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. A chama a rota com `{ part_numbers: [2] }` em um vídeo de uma única parte
    - expect: 400 com `error: "VALIDATION_ERROR"`

#### 2.4. recusa-video-fora-de-rascunho

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. Gravar `status: "ready"` no banco e A chamar a rota
    - expect: 409 com `error: "INVALID_UPLOAD_STATE"`
