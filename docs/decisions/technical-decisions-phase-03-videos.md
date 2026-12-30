---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-29
scope_description: "Backend da Fase 03 — upload de até 10GB direto ao object storage, fila e worker de processamento (FFmpeg), organização do storage, URL única, streaming/download, ciclo de status e tratamento de falhas."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — recebe o módulo de vídeos, o worker e a infraestrutura nova (storage e fila) no Compose. Todas as decisões abaixo são implementadas aqui.
- `next-frontend/` — sem decisão em aberto neste documento: a interface de vídeo está fora do escopo desta entrega. As TDs marcadas `Cross-layer` definem contratos que o frontend consumirá depois, mas não geram trabalho em `next-frontend/` agora.

_Decisões herdadas que não são reabertas:_ configuração com `@nestjs/config` + `registerAs` + Joi (Fase 01); guard JWT global com `@Public()`, exceções de domínio, `class-validator` e `@nestjs/throttler` (Fase 02); `@nestjs/swagger` com `openapi.json` exportado; frontend em BFF estrito (o navegador não chama a API Nest diretamente).

_Já definido pelo projeto:_ o object storage é compatível com S3, com MinIO no ambiente local. Aqui se decide como usá-lo, não qual tipo de storage adotar.

---

## TD-01: Tecnologia da fila de processamento

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** O diagrama de arquitetura deixa a fila como "TBD". Ela liga a API (que publica) ao worker (que consome) e precisa suportar jobs longos, novas tentativas e detecção de worker que caiu. Versões instaladas que limitam a escolha: NestJS 11.1.16, Node 25.6 no container, PostgreSQL 17 e Jest 30 com `ts-jest` em CommonJS.

**Options:**

### Option A: BullMQ + Redis (`@nestjs/bullmq`)
- Fila sobre Redis com integração oficial do NestJS (`@Processor`, `@InjectQueue`). O worker renova o lock do job enquanto trabalha; se ele cair, o job é considerado parado e volta para a fila.
- **Pros:** integração oficial; tentativas com backoff, `jobId` para evitar duplicidade e concorrência já prontos; o guia de testes do projeto já traz o padrão BullMQ.
- **Cons:** adiciona o Redis à stack; não participa da transação do PostgreSQL (ver TD-12). A versão 12 do `@nestjs/bullmq` é só ESM; para o Jest em CommonJS do projeto, usar a linha 11.x com `bullmq` 5.x.

### Option B: pg-boss (sobre o PostgreSQL)
- Fila em tabelas do PostgreSQL já existente. Oferece tentativas, expiração, heartbeat e dead letter.
- **Pros:** nenhuma infraestrutura nova; pode criar o job na mesma transação que atualiza o vídeo, eliminando o problema da TD-12.
- **Cons:** sem integração oficial com NestJS; a versão atual (12) é só ESM; mistura carga de fila com a do banco; não há um serviço de fila próprio no Compose, contrariando o diagrama de arquitetura e o que a fase pede.

### Option C: RabbitMQ
- Broker AMQP dedicado, com confirmação de entrega e dead-letter exchanges.
- **Pros:** broker maduro, independente de linguagem; bom para vários consumidores e roteamento complexo.
- **Cons:** tentativas com backoff precisam ser montadas com filas extras; o tempo padrão para confirmar uma mensagem é de 30 minutos e exige ajuste para jobs longos; o `@golevelup/nestjs-rabbitmq` atual exige NestJS 11.1.24+, acima do instalado. Capacidade além do que um único tipo de job precisa.

**Recommendation:** **Option A (BullMQ + Redis)** — entrega tentativas, backoff e recuperação de jobs parados com integração oficial do NestJS, e mantém a fila como serviço próprio no Compose, como prevê a arquitetura. Perde-se a transação única que o pg-boss daria; a TD-12 trata disso. O BullMQ 6 também aceita PostgreSQL, mas esse backend é de julho de 2026 e exige sair da linha compatível com o Jest atual.

**Decision:** A (BullMQ + Redis)
**Libraries:** `@nestjs/bullmq@^11.x`, `bullmq@^5.x`

---

## TD-02: Onde e como o worker roda

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** O processamento de vídeo consome CPU e não pode afetar a API. A arquitetura prevê um container "Video Worker" separado. Depende da TD-01.

**Options:**

### Option A: Container separado, mesmo código, outro ponto de entrada
- O `nestjs-project/` ganha um segundo ponto de entrada que inicia o Nest sem servidor HTTP (`createApplicationContext`) e carrega só os módulos do worker. No Compose, um serviço próprio executa esse processo ao subir.
- **Pros:** reaproveita entidades, configuração e módulos sem duplicar; isola CPU e falhas da API; pode ser escalado separadamente.
- **Cons:** API e worker compartilham as dependências; é preciso cuidar para que a API não registre o consumidor.

### Option B: Consumidor dentro do processo da API
- O mesmo processo atende HTTP e consome a fila.
- **Pros:** o mais simples; nenhum serviço novo.
- **Cons:** processamento concorre com as requisições; reiniciar a API interrompe jobs; não atende ao worker separado previsto na arquitetura.

### Option C: Subprojeto independente
- Um novo diretório na raiz, com `package.json` próprio.
- **Pros:** isolamento total de dependências e de deploy.
- **Cons:** duplica entidades e configuração ou exige criar pacotes compartilhados, estrutura que o monorepo ainda não tem.

**Recommendation:** **Option A** — cumpre o isolamento exigido sem duplicar a entidade de vídeo nem a configuração. O custo é manter dois pontos de entrada no mesmo projeto.

**Decision:** A (container separado, mesmo código, outro ponto de entrada)

---

## TD-03: Estratégia de upload de até 10GB

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** O arquivo não pode passar pela API de forma que a trave. No S3, um envio único (PUT) aceita no máximo 5GB, portanto 10GB exige upload em partes (até 10.000 partes, de 5MiB a 5GiB cada). A sequência de chamadas é um contrato entre backend e cliente.

**Options:**

### Option A: Multipart com URLs pré-assinadas, direto ao storage
- O cliente pede o início; a API cria o rascunho, abre o multipart e devolve URLs assinadas por parte. O cliente envia as partes direto ao storage e avisa a API, que conclui o multipart e enfileira o processamento.
- **Pros:** os bytes não passam pela API; partes em paralelo e reenvio só da parte que falhou; mesma API no MinIO e no S3.
- **Cons:** o cliente fica mais complexo; exige CORS e um endereço de storage acessível ao navegador (TD-04); uploads abandonados deixam partes que precisam ser limpas.

### Option B: Protocolo tus (`@tus/server` + `@tus/s3-store`)
- Protocolo aberto de upload retomável. O cliente envia pedaços ao servidor tus, que os grava no S3.
- **Pros:** retomada padronizada; clientes prontos (Uppy, `tus-js-client`).
- **Cons:** todos os bytes atravessam um servidor Node nosso, consumindo rede e conexões; pacotes só ESM; sem integração oficial com NestJS.

### Option C: Streaming pela API para o storage
- A API recebe o corpo da requisição em stream e o repassa ao storage, sem guardar em memória.
- **Pros:** cliente trivial (uma requisição); storage não precisa ser exposto.
- **Cons:** cada upload ocupa a API por horas; uma queda de conexão obriga a recomeçar os 10GB. É o caminho que o enunciado aponta como errado.

**Recommendation:** **Option A** — é a única em que a API trata só de autorização e estado, nunca dos bytes. Parâmetros propostos: partes de 64MiB (160 partes para 10GiB); URLs emitidas em lotes e com validade curta, pois um upload longo ultrapassa a validade de uma emissão única; tamanho declarado conferido no início e tamanho real conferido na conclusão; lista de partes lida do próprio storage ao concluir, em vez de confiar no cliente. A limpeza de uploads abandonados por regra de ciclo de vida deve ser confirmada no storage escolhido na TD-05.

**Decision:** A (multipart com URLs pré-assinadas; formatos aceitos: MP4, MOV, WebM e MKV — outros recusados no início do upload; arquivo que o ffprobe não lê como vídeo vai para `error`)
**Libraries:** `@aws-sdk/client-s3@^3.x`, `@aws-sdk/s3-request-presigner@^3.x`

---

## TD-04: Organização do storage e endereços de acesso

**Scope:** Cross-layer

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** É preciso definir buckets, chaves e quem pode ler. Há também um detalhe que quebra o fluxo se ignorado: a URL assinada vale só para o host usado na assinatura. API e worker acessam o storage pelo nome do serviço no Compose; o navegador está fora dessa rede e precisa de um endereço público.

**Options:**

### Option A: Um bucket privado, com prefixo por vídeo
- Chaves `videos/{id}/original` e `videos/{id}/thumbnail.jpg`. Toda leitura usa URL assinada.
- **Pros:** uma única regra de acesso; tudo de um vídeo fica junto, facilitando exclusão; nada é exposto por engano.
- **Cons:** thumbnails também precisam de assinatura, o que reduz o cache do navegador em listagens futuras.

### Option B: Dois buckets — vídeos privados e thumbnails públicos
- O bucket de thumbnails permite leitura anônima com URL fixa.
- **Pros:** thumbnails com URL estável, simples e fácil de colocar em cache/CDN.
- **Cons:** duas políticas para manter; o thumbnail de um vídeo ainda não publicado fica acessível a quem souber a chave.

**Recommendation:** **Option A** — as regras de visibilidade só chegam na Fase 04, então é mais seguro começar com tudo privado; abrir thumbnails depois é simples, o inverso não. Em ambas as opções, configurar dois endereços: um interno (nome do serviço no Compose), para API e worker, e um público, usado apenas para assinar URLs entregues ao cliente.

**Decision:** A (um bucket privado, prefixo por vídeo)

---

## TD-05: Imagem do servidor S3 no ambiente local

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** O projeto prevê MinIO, mas o repositório `minio/minio` foi arquivado em 2026 e as imagens oficiais não estão mais disponíveis: em 2026-12-29, `minio/minio`, `minio/mc` (Docker Hub) e `quay.io/minio/minio` falharam na consulta. Um `compose.yaml` com a imagem tradicional não sobe em uma máquina nova.

**Options:**

### Option A: Silo (`pgsty/silo`), fork mantido do MinIO
- Continuação comunitária do código do MinIO (antes `pgsty/minio`), com a mesma API S3 e as mesmas variáveis `MINIO_*`.
- **Pros:** é o MinIO que o projeto prevê, com correções de segurança; versões com tag fixa; imagem pequena (cerca de 55MB na versão publicada como `pgsty/minio`).
- **Cons:** depende de um mantenedor comunitário, sem vínculo com a MinIO Inc.; licença AGPL-3.0, igual à do original.

### Option B: MinIO empacotado pela Chainguard (`cgr.dev/chainguard/minio`)
- Imagem do MinIO reconstruída por uma empresa de segurança.
- **Pros:** mantém o nome e o código MinIO; foco em imagens com poucas vulnerabilidades.
- **Cons:** a tag consultada foi `latest`, então a versão teria de ser fixada por digest; o código de origem está arquivado.

### Option C: RustFS (`rustfs/rustfs`)
- Servidor compatível com S3 escrito em Rust, licença Apache-2.0.
- **Pros:** projeto ativo, licença permissiva.
- **Cons:** implementação diferente do MinIO, com versão 1.x recente; mais risco de diferenças em multipart e URLs assinadas.

**Recommendation:** **Option A (Silo)** — preserva o comportamento do MinIO previsto no projeto e permite fixar a versão. Como o código usa apenas a API S3, trocar a imagem depois não altera a aplicação. Fixar a tag no plano, nunca `latest`.

**Note:** A decisão diverge da recomendação (Option A, Silo): o usuário escolheu a imagem da Chainguard, que subiu e respondeu em um teste local dele. A Option B é a que vale. Como só a tag `latest` foi consultada, fixar a imagem por digest no Compose. Usar volume nomeado para os dados.

**Decision:** B (MinIO da Chainguard, `cgr.dev/chainguard/minio`, fixado por digest)

---

## TD-06: Como executar FFmpeg e ffprobe

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** O worker precisa extrair duração e metadados (ffprobe) e gerar o thumbnail (ffmpeg). A imagem atual (`node:25.6.0-slim`, Debian 12) não traz esses programas. Os testes rodam no container da API e, por regra do desafio, devem exercitar o processamento real.

**Options:**

### Option A: Binário do sistema + `child_process` do Node
- Instalar `ffmpeg` pelo `apt` na imagem e chamá-lo com `spawn`, passando os argumentos em lista. O ffprobe devolve JSON.
- **Pros:** nenhuma dependência npm; atualização de segurança pelo Debian; controle total de tempo limite e cancelamento.
- **Cons:** é preciso escrever e testar um pequeno serviço para montar argumentos e tratar erros; a imagem fica maior.

### Option B: `fluent-ffmpeg`
- Biblioteca que monta comandos FFmpeg com API encadeada.
- **Pros:** API conhecida, com muitos exemplos.
- **Cons:** descontinuada no npm ("Package no longer supported") e com repositório arquivado; ainda exige o binário.

### Option C: Binário via npm (`ffmpeg-static` e similares) + `child_process`
- O pacote baixa um binário pronto durante a instalação.
- **Pros:** não altera o Dockerfile.
- **Cons:** binário obtido de terceiros na instalação; ffprobe exige outro pacote; atualizações dependem do mantenedor.

**Recommendation:** **Option A** — são só dois comandos (ler metadados e extrair um frame), o que não justifica uma biblioteca, menos ainda uma descontinuada. Instalar o FFmpeg na imagem compartilhada por API e worker permite testar o processamento real. Thumbnail proposto: JPEG de um frame a 10% da duração, evitando a tela preta comum no início.

**Decision:** A (binário do sistema + `child_process`; metadados guardados: duração, largura, altura, codec de vídeo, codec de áudio, formato e tamanho do arquivo)

---

## TD-07: Como o worker lê o arquivo original

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** O original pode ter 10GB. O worker precisa apenas dos metadados e de um frame, não do arquivo inteiro. Depende da TD-06.

**Options:**

### Option A: Ler por URL assinada, sem baixar
- O worker gera uma URL assinada pelo endereço interno e a passa ao ffprobe/ffmpeg, que buscam só os trechos necessários por requisições parciais (Range).
- **Pros:** não ocupa disco; mais rápido para arquivos grandes; permite processar vídeos em paralelo sem reservar 10GB para cada um.
- **Cons:** depende de o storage atender Range; arquivos com o índice no fim exigem leituras extras; erros de rede aparecem como erros do FFmpeg.

### Option B: Baixar para disco temporário
- O worker baixa o original, processa localmente e apaga.
- **Pros:** comportamento previsível para qualquer formato; várias passagens sem reler da rede.
- **Cons:** até 10GB de disco e de transferência por job para extrair um frame; exige limpeza garantida mesmo em falhas.

**Recommendation:** **Option A** — transferir 10GB para obter metadados e uma imagem é desperdício. Se uma fase futura fizer transcodificação completa, a Option B volta a fazer sentido. Confirmar no início da implementação, com um MP4 cujo índice esteja no fim.

**Decision:** A (URL assinada, sem baixar)

---

## TD-08: Identificador da URL única

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Cada vídeo precisa de um identificador público estável, usado nas rotas da API e, depois, nas páginas do frontend. As tabelas atuais usam UUID como chave primária.

**Options:**

### Option A: Usar o próprio UUID da chave primária
- A URL contém o `id` do vídeo.
- **Pros:** nenhum campo novo; colisão desprezível.
- **Cons:** URL longa (36 caracteres); expõe a chave interna e amarra a URL a ela.

### Option B: Código curto aleatório em coluna própria
- 8 bytes de `crypto.randomBytes` em base64url, resultando em 11 caracteres, com restrição `UNIQUE` e nova tentativa em caso de conflito.
- **Pros:** URL curta, no estilo do YouTube; não é sequencial; a unicidade é garantida pelo banco; não exige biblioteca.
- **Cons:** uma coluna e um índice a mais; é preciso tratar o conflito, ainda que raríssimo.

### Option C: Código derivado de um número sequencial (Sqids)
- Codifica um contador em texto curto.
- **Pros:** sem colisão por construção; URL curta.
- **Cons:** reversível, o que permite enumerar vídeos; exige sequência e biblioteca.

**Recommendation:** **Option B** — URL curta e difícil de adivinhar, propriedade útil para os vídeos "unlisted" da Fase 04. O tratamento de conflito repete o padrão que o `ChannelsService` já usa para nicknames.

**Decision:** B (código curto aleatório de 11 caracteres, com `UNIQUE`)

---

## TD-09: Entrega do streaming e do download

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** O player busca trechos do arquivo com o cabeçalho `Range` e recebe `206 Partial Content`. É preciso decidir quem responde essas requisições. O diagrama de arquitetura prevê que o frontend reproduza direto do storage. Depende da TD-04.

**Options:**

### Option A: A API autoriza e redireciona (302) para uma URL assinada
- `GET` de streaming ou download valida o acesso e redireciona para o storage, que responde ao `Range`. No download, a URL assinada pede `Content-Disposition: attachment`.
- **Pros:** os bytes não passam pela API; endereço estável por vídeo, utilizável em player, link ou `curl`; suporte a Range nativo do S3.
- **Cons:** a URL expira e pode vencer durante uma sessão longa; quem recebe a URL pode usá-la até o vencimento.

### Option B: A API devolve a URL assinada em JSON
- Igual à anterior, mas o cliente recebe a URL no corpo e a coloca no player.
- **Pros:** o cliente conhece o vencimento e pode renovar; encaixa bem no BFF.
- **Cons:** não funciona diretamente como `src` nem como link; todo consumidor precisa de um passo extra.

### Option C: A API repassa os bytes com suporte a Range
- A API lê o trecho no storage e responde `206`.
- **Pros:** storage totalmente oculto; controle de acesso a cada requisição.
- **Cons:** todo o tráfego de vídeo passa pela API, recriando na leitura o problema evitado no upload.

**Recommendation:** **Option A** — segue o diagrama e mantém o tráfego fora da API. A diferença para a B é pequena; pesa a favor da A ter um endereço direto por vídeo, e o BFF ainda pode ler o destino do redirecionamento. Validade proposta: 6 horas, configurável. Verificar o `Content-Disposition` também em respostas parciais, pois a documentação do S3 só o garante em respostas `200`.

**Decision:** A (redirecionamento 302 para URL assinada)

---

## TD-10: Quem pode assistir e baixar nesta fase

**Scope:** Backend

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Publicação e visibilidade (público/unlisted) só chegam na Fase 04, mas a visão geral do projeto diz que qualquer pessoa assiste sem cadastro. A Fase 03 precisa de uma regra provisória para a matriz de autorização.

**Options:**

### Option A: Vídeo pronto é acessível a quem tem a URL; os demais, só ao dono
- Vídeos com status "pronto" podem ser vistos e baixados sem login por quem tem o link. Rascunho, processando e erro só aparecem para o dono do canal.
- **Pros:** coerente com o acesso anônimo do projeto; permite demonstrar streaming e download sem login; funciona como um "unlisted" até a Fase 04.
- **Cons:** o dono ainda não consegue manter privado um vídeo já processado.

### Option B: Somente o dono, até a Fase 04
- Todo acesso exige autenticação e posse.
- **Pros:** postura mais restritiva; nada fica visível antes de existir publicação.
- **Cons:** contraria o acesso anônimo previsto; a regra seria refeita na fase seguinte.

**Recommendation:** **Option A** — respeita a premissa de acesso anônimo e, com o código não adivinhável da TD-08, o vídeo só é encontrado por quem recebeu o link. Upload e acompanhamento do processamento continuam exclusivos do dono nas duas opções.

**Decision:** A (vídeo pronto acessível a quem tem a URL; demais status só ao dono)

---

## TD-11: Ciclo de status e falhas no processamento

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** O status é gravado pela API e pelo worker e lido pelo cliente. É preciso definir os estados e o que acontece quando o processamento falha. Há dois tipos de falha: temporária (rede, storage fora do ar) e definitiva (o arquivo não é um vídeo). Depende da TD-01.

**Options:**

### Option A: Quatro estados, com novas tentativas automáticas
- `draft` → `processing` → `ready` ou `error`. Falha temporária é repetida com espera crescente; falha definitiva vai direto para `error`. O motivo fica registrado no vídeo.
- **Pros:** corresponde ao ciclo pedido; simples para o cliente; falhas passageiras se resolvem sozinhas.
- **Cons:** `draft` não distingue upload em andamento de upload abandonado; após `error`, o usuário precisa enviar o vídeo de novo.

### Option B: Option A + reprocessamento manual
- Acrescenta uma rota para o dono recolocar na fila um vídeo em `error`.
- **Pros:** evita reenviar 10GB após uma indisponibilidade longa.
- **Cons:** mais uma rota, regra de autorização e testes, para algo que o plano da fase não pede.

### Option C: Estados detalhados
- `draft`, `uploading`, `uploaded`, `processing`, `ready`, `error`, `aborted`.
- **Pros:** mais visibilidade do andamento.
- **Cons:** mais transições para validar e testar sem capacidade da fase que as use.

**Recommendation:** **Option A** — cobre exatamente o ciclo pedido. Parâmetros propostos: 3 tentativas com espera exponencial; o vídeo permanece em `processing` entre elas e só passa a `error` na última. O arquivo original é mantido em caso de erro, o que deixa a Option B possível no futuro. O processamento deve poder repetir sem efeito duplicado, pois a fila pode entregar o mesmo job mais de uma vez.

**Note:** A decisão diverge da recomendação (Option A): o usuário escolheu a Option B, que é a que vale. Além do ciclo da Option A (3 tentativas com espera exponencial), há uma rota para o dono recolocar na fila um vídeo em `error`, sem reenviar o arquivo. Como a TD-12 usa `jobId` igual ao `id` do vídeo, o job que falhou precisa ser removido ou reexecutado antes, senão a nova publicação é ignorada.

**Decision:** B (quatro estados + tentativas automáticas + rota de reprocessamento manual)

---

## TD-12: Consistência entre o banco e a fila

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Ao concluir o upload, a API altera o status no PostgreSQL e publica o job no Redis. São dois sistemas, sem transação comum: uma falha entre as duas escritas deixaria o vídeo em `processing` para sempre. Só se aplica se a TD-01 for A ou C; com o pg-boss, o job entraria na própria transação.

**Options:**

### Option A: Gravar, publicar em seguida e permitir repetir a conclusão
- A API grava o status e publica o job com `jobId` igual ao `id` do vídeo. Se a publicação falhar, desfaz o status e devolve erro. Chamar a conclusão de novo é seguro: o `jobId` impede job duplicado.
- **Pros:** sem tabela nem processo extra; a mesma chamada serve de recuperação.
- **Cons:** se a API cair exatamente entre as duas escritas, o vídeo só avança quando o cliente repetir a chamada.

### Option B: Tabela de saída (transactional outbox)
- O evento é gravado no banco na mesma transação do status, e um processo o publica na fila depois.
- **Pros:** nenhum evento se perde, sem depender do cliente.
- **Cons:** nova tabela, novo processo e limpeza periódica, para um único tipo de evento.

### Option C: Varredura periódica
- Uma tarefa agendada procura vídeos parados em `processing` sem job e os republica.
- **Pros:** recupera também falhas não previstas.
- **Cons:** demora até a próxima varredura; exige definir com segurança quando um job está "parado", já que há processamentos longos.

**Recommendation:** **Option A** — a janela de falha é de milissegundos e tem recuperação simples, enquanto o outbox adiciona infraestrutura que um único evento não justifica. Se surgirem mais eventos nas próximas fases, vale reavaliar a B.

**Decision:** A (gravar, publicar em seguida e permitir repetir a conclusão)

---

## TD-13: Storage usado nos testes

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** O guia de testes do projeto (`testing-guide-nestjs-project`, `references/external-systems.md`) indica sistema de arquivos local para testes de storage. Já o enunciado do desafio pede para não simular o que pode rodar de verdade no Compose. As duas orientações conflitam, e multipart, URL assinada e Range não existem em um sistema de arquivos.

**Options:**

### Option A: Storage S3 real do Compose
- Testes de integração e e2e usam o mesmo serviço da TD-05, com bucket separado para testes.
- **Pros:** exercita multipart, assinatura e Range reais; uma única implementação de storage.
- **Cons:** os testes dependem do container no ar e ficam um pouco mais lentos; é preciso limpar o bucket; o guia do projeto precisa ser atualizado.

### Option B: Adaptador de sistema de arquivos nos testes
- Uma interface de storage com duas implementações: local para testes e S3 para uso real.
- **Pros:** segue o guia atual; testes mais rápidos.
- **Cons:** o fluxo central da fase não seria testado; mais uma implementação para manter; contraria o enunciado.

**Recommendation:** **Option A** — o risco da fase está justamente em multipart, assinatura e Range, que só o storage real comprova. Atualizar o guia de testes junto com a implementação para eliminar o conflito.

**Decision:** A (storage S3 real do Compose)

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Tecnologia da fila de processamento | A (BullMQ + Redis) | A |
| TD-02 | Backend | Onde e como o worker roda | A (container separado, mesmo código) | A |
| TD-03 | Cross-layer | Estratégia de upload de até 10GB | A (multipart com URLs pré-assinadas) | A |
| TD-04 | Cross-layer | Organização do storage e endereços de acesso | A (um bucket privado, prefixo por vídeo) | A |
| TD-05 | Repo-wide | Imagem do servidor S3 no ambiente local | A (Silo, fork mantido do MinIO) | B |
| TD-06 | Backend | Como executar FFmpeg e ffprobe | A (binário do sistema + `child_process`) | A |
| TD-07 | Backend | Como o worker lê o arquivo original | A (URL assinada, sem baixar) | A |
| TD-08 | Cross-layer | Identificador da URL única | B (código curto aleatório) | B |
| TD-09 | Cross-layer | Entrega do streaming e do download | A (redirecionamento para URL assinada) | A |
| TD-10 | Backend | Quem pode assistir e baixar nesta fase | A (vídeo pronto acessível pela URL) | A |
| TD-11 | Backend | Ciclo de status e falhas no processamento | A (quatro estados + tentativas automáticas) | B |
| TD-12 | Backend | Consistência entre o banco e a fila | A (publicar em seguida, conclusão repetível) | A |
| TD-13 | Backend | Storage usado nos testes | A (storage S3 real do Compose) | A |

## Sources

Consultadas em 2026-12-29:

- BullMQ — [documentação](https://docs.bullmq.io/), [backend PostgreSQL](https://docs.bullmq.io/guide/postgresql), [sandboxed processors](https://github.com/taskforcesh/bullmq/blob/master/docs/gitbook/guide/workers/sandboxed-processors.md)
- pg-boss — [README](https://github.com/timgit/pg-boss/blob/master/README.md), [heartbeat e expiração](https://github.com/timgit/pg-boss/blob/master/docs/api/queues.md), [adaptadores de transação](https://github.com/timgit/pg-boss/blob/master/docs/api/adapters.md)
- RabbitMQ — [consumidores e tempo de confirmação](https://www.rabbitmq.com/docs/consumers)
- Amazon S3 — [limites do multipart](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html), [envio de objetos](https://docs.aws.amazon.com/AmazonS3/latest/userguide/upload-objects.html), [GetObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html)
- MinIO e alternativas — [fim do desenvolvimento aberto (InfoQ)](https://infoq.com/news/2025/12/minio-s3-api-alternatives/), [repositório arquivado](https://github.com/minio/minio), [Silo no Docker Hub](https://hub.docker.com/r/pgsty/silo), [Chainguard MinIO](https://edu.chainguard.dev/chainguard/containers/getting-started/minio/), [RustFS](https://github.com/rustfs/rustfs)
- FFmpeg — [`fluent-ffmpeg` descontinuado](https://npmjs.com/package/fluent-ffmpeg), [leitura parcial por HTTP](https://ffmpeg.org/pipermail/ffmpeg-user/2020-May/048818.html), [extração de frame por URL](https://wistia.com/blog/faster-thumbnail-extraction-ffmpeg)
- tus — [servidor Node](https://github.com/tus/tus-node-server), [s3-store](https://github.com/tus/tus-node-server/tree/main/packages/s3-store)
- Versões e compatibilidade de pacotes: registro npm (`npm view`)
