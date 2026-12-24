# Registro de incidentes

Erros que aconteceram de verdade enquanto eu instalava este harness usando o Claude Code (agente rodando comandos no meu terminal, Windows + WSL). Para cada um: o que aconteceu, o que mudou no harness para não repetir e o commit da mudança.

Regra da casa: incidente novo entra aqui junto com a mudança de gate, hook, script ou doc que o impede. Se a correção foi só "tomar cuidado", não conta.

## 1. Script do kit quebrou com `$'\r': command not found`

- **O que aconteceu:** o agente clonou o repositório pelo Git do Windows (`core.autocrlf=true`) e rodou `bash kit-gates/verificar.sh` no WSL. Os arquivos vieram com CRLF e o bash morreu na linha 3 (`set: -: invalid option`, `$'\r': command not found`). O mesmo aconteceria com qualquer script de subida ou com o hook.
- **Mudança no harness:** o `.gitattributes` passou a forçar LF no checkout, mas isso não pega o CRLF que um editor grava depois. Por isso entrou a regra P4 nos gates: qualquer script, hook ou o `verificar.sh` com `\r` derruba os gates e o commit.
- **Commit:** `3f97cef` (gates: P4 barra script com CRLF)

## 2. `pkill -f` matou o próprio shell e deixou um worker órfão

- **O que aconteceu:** para derrubar a API e o worker da linha de base, o agente rodou `pkill -f 'tsx src/main.ts'; pkill -f 'tsx src/jobs/triage-worker.ts'` dentro de um `bash -lc "..."`. O padrão casou com a linha de comando do próprio shell, que morreu (exit 15) antes do segundo `pkill`: a API caiu, o worker ficou vivo, conectado ao banco, e o container não foi removido. Com duas cópias no ar, o mesmo `pkill` derrubaria a API da outra cópia também (o `CLAUDE.md` antigo ainda mandava `kill -9` no processo da porta).
- **Mudança no harness:** `scripts/derrubar.sh` + `scripts/lib/copia.sh`. A subida põe cada processo no próprio grupo (`set -m`) e grava o pid em `.balcao/pids/`; a derrubada mata só esse grupo (TERM, depois KILL), nunca por nome. O `AGENTS.md` diz para não usar `pkill`/`kill -9` na porta.
- **Commit:** `7ae8bef` (derrubar.sh: para só a cópia atual, pelo grupo de processos salvo)

## 3. Seguir o README antigo falhou na porta 5432

- **O que aconteceu:** o agente seguiu o passo 1 do README original (`docker compose up -d`) e o container não subiu: `Bind for 0.0.0.0:5432 failed: port is already allocated`. A máquina já tinha outro Postgres de outro projeto na 5432. O README antigo mandava parar o Postgres da máquina; o `CLAUDE.md` antigo proibia mudar a porta.
- **Mudança no harness:** o Postgres virou um só para todas as cópias, numa porta longe da padrão, e o `subir.sh` acha a porta sozinho: usa a do container que já está no ar ou a primeira livre a partir da 55432. Ninguém precisa parar o banco de outro projeto. A mesma mudança põe uma trava entre subidas simultâneas e ignora `PORT`/`DATABASE_URL` exportados no shell.
- **Commit:** `0e8363e` (subida acha porta livre pro postgres, trava entre cópias e ignora env do shell)

## 4. Primeira subida em máquina limpa falhou com "the database system is shutting down"

- **O que aconteceu:** na primeira execução do `subir.sh` o volume do Postgres estava vazio. A imagem oficial sobe um servidor temporário só no socket Unix para rodar o init, desliga e sobe o definitivo. O healthcheck (`pg_isready` pelo socket) deu verde nesse servidor temporário, o `docker compose up --wait` liberou e o `CREATE DATABASE` caiu no meio do desligamento. Na segunda vez funcionava, então o erro só aparece num clone limpo, justamente o caso do avaliador.
- **Mudança no harness:** healthcheck por TCP (`pg_isready -h 127.0.0.1`, que o servidor temporário não atende) e um laço no `subir.sh` que espera uma consulta de verdade antes de criar a base.
- **Commit:** `047e9d9` (healthcheck do postgres por tcp e espera conexão real na subida)

## 5. Violação de G5 aparecia como G2

- **O que aconteceu:** testando os gates com formas diferentes das do kit, o agente plantou `import { env } from 'node:process'` num serviço. O ESLint acusou, mas o `scripts/gates.mjs` só classificava como G5 mensagens que *começam* com `G5:`, e o `no-restricted-imports` põe o texto dele antes ("'node:process' import is restricted..."). Resultado: a linha saiu como `G2`, e um avaliador procurando `G5 <arquivo>` não acharia.
- **Mudança no harness:** a classificação procura o marcador `G5:` em qualquer posição da mensagem. O caso passou a fazer parte da bateria de variações que rodo junto com o kit.
- **Commit:** `98dff80` (gates: G5 vindo de no-restricted-imports não era classificado como G5)

## 6. Kit todo verde, e os gates com furo

- **O que aconteceu:** o agente configurou o Knip do front sem declarar a entrada e deu a G10 por pronta porque o kit passou inteiro. Sem `entry`, o Knip trata `src/index.*` e `src/cli.*` como entrada, então um `web/src/index.ts` morto passava. Plantando 152 violações escritas de outras formas, 35 não foram barradas como deviam: dependência que também é peer opcional do Vite (`sass`, `terser`), arquivo morto `.js`/`.jsx`/`.mts`, erro de tipo em `.d.ts`, `const p = process` antes do `p.env`, import de `api/` em `web/scripts/`.
- **Mudança no harness:** entradas explícitas e todas as extensões no Knip; `scripts/lib/analise.mjs` confere o que o Knip e o dependency-cruiser não veem; a G5 virou uma regra de ESLint que segue o objeto em vez de procurar o texto `process.env`.
- **Commit:** `c4e9a61` (gates: fecha furos da G1, G5, G8 e G10 que o kit não pega)

## 7. Gates vermelhos sem nenhuma violação

- **O que aconteceu:** com a máquina ocupada (quatro cópias rodando gates juntas), o teste de login, que calcula bcrypt, passou dos 5 segundos padrão do Vitest. A G3 falhou sem ninguém ter mexido no código, e um agente nessa situação sai caçando erro que não existe. No mesmo teste apareceu o inverso: uma promise rejeitada sem `await` derrubava o Vitest, mas a linha da G3 citava o `vitest.config.mts` em vez do teste culpado.
- **Mudança no harness:** `testTimeout` de 20 segundos na configuração dos testes unitários, e o `scripts/gates.mjs` lê da saída do Vitest o arquivo que originou o erro não tratado.
- **Commit:** `ec9bd8d` (gates: G3 não estoura em máquina lenta e cita o teste do erro solto)
