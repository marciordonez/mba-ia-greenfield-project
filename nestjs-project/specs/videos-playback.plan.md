---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.12
target_file: nestjs-project/test/videos-playback.e2e-spec.ts
---

# GET /videos/{publicId}, /stream e /download — Test Plan

## Application Overview

Consulta pela URL única do vídeo, reprodução via streaming e download. Vídeo `ready` é público; nos demais status só o dono o enxerga.

## Test Scenarios

### 1. Consulta

**Setup:** subir o `AppModule` com o `ValidationPipe` e os filtros do `main.ts`; `beforeEach` limpa tabelas e throttler; usuários A e B logados; vídeo de A com o arquivo enviado de verdade ao MinIO (`filename: "ferias.mp4"`). O status e o `thumbnail_key` são gravados direto no banco, sem o worker.

#### 1.1. anonimo-ve-video-pronto

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. GET /videos/{publicId} sem token, com o vídeo `ready`
    - expect: 200 com `public_id`, `title`, `status: "ready"` e `thumbnail_url`
    - expect: `error_reason` não vem preenchido

#### 1.2. video-nao-pronto-fica-oculto

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. GET /videos/{publicId} em vídeo `error`, sem token e depois com token de B
    - expect: 404 com `error: "VIDEO_NOT_FOUND"` nos dois casos

#### 1.3. dono-ve-video-nao-pronto

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. A chama GET /videos/{publicId} no mesmo vídeo `error`, com `error_reason` gravado
    - expect: 200 com `status: "error"` e `error_reason`

### 2. Streaming

**Setup:** o mesmo do grupo 1.

#### 2.1. redireciona-e-entrega-trecho

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. GET /videos/{publicId}/stream sem token, vídeo `ready`
    - expect: 302 com `Location` apontando para o storage
  2. Requisitar o `Location` com `Range: bytes=0-9`
    - expect: 206 com 10 bytes e cabeçalho `Content-Range`

#### 2.2. recusa-video-nao-pronto

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. A chama a rota em vídeo `processing`
    - expect: 409 com `error: "VIDEO_NOT_READY"`
  2. Chamar a mesma rota sem token
    - expect: 404 com `error: "VIDEO_NOT_FOUND"`

### 3. Download

**Setup:** o mesmo do grupo 1.

#### 3.1. baixa-como-anexo

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. GET /videos/{publicId}/download sem token, vídeo `ready`
    - expect: 302 com `Location`
  2. Requisitar o `Location`
    - expect: 200 com `Content-Disposition: attachment` contendo `ferias.mp4` e os mesmos bytes enviados

#### 3.2. recusa-video-nao-pronto

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-30T03:33:14Z

**Steps:**
  1. A chama a rota em vídeo `processing`
    - expect: 409 com `error: "VIDEO_NOT_READY"`
