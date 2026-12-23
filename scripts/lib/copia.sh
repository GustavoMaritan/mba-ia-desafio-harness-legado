# Funcoes comuns de subir.sh e derrubar.sh. Bash 3.2+ (macOS) e Linux.
# Tudo que e da copia fica em .balcao/ (ignorado pelo git): portas, pids, logs e anexos.

# Variável exportada no shell de quem roda vence o .env (node, prisma, vite e compose). Aqui só vale o da cópia.
unset DATABASE_URL DATABASE_URL_TEST JWT_SECRET AI_MODE OPENAI_API_KEY UPLOAD_DIR PORT TRIAGE_INTERVAL_MS \
  CORS_ORIGIN VITE_API_URL NODE_ENV NODE_OPTIONS COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES

RAIZ=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
ESTADO="$RAIZ/.balcao"
ARQ_ESTADO="$ESTADO/copia.env"
PIDS="$ESTADO/pids"
LOGS="$ESTADO/logs"
ANEXOS="$ESTADO/anexos"

# Postgres unico para todas as copias (projeto compose fixo em docker-compose.yml), uma base por copia.
PG_PEDIDA=${BALCAO_PG_PORT:-}
PG_PORTA=${PG_PEDIDA:-55432}

# Faixas de porta: 20 vagas para API e front.
API_BASE=4100
WEB_BASE=5180
VAGAS=20

msg() { printf '%s\n' "$*"; }
erro() { printf 'erro: %s\n' "$*" >&2; }

compose() { BALCAO_PG_PORT=$PG_PORTA docker compose -p balcao-compartilhado -f "$RAIZ/docker-compose.yml" "$@"; }

psql_admin() { compose exec -T db psql -U balcao -d postgres -tAc "$1"; }

# Identificador estavel da copia: derivado do caminho absoluto da pasta (cada worktree tem o seu).
id_da_copia() { printf '%s' "$RAIZ" | cksum | cut -d' ' -f1; }

nome_do_banco() {
  local base
  base=$(basename "$RAIZ" | LC_ALL=C tr 'A-Z' 'a-z' | LC_ALL=C tr -c 'a-z0-9\n' '_' | LC_ALL=C cut -c1-24)
  printf 'balcao_%s_%s' "$base" "$(( $(id_da_copia) % 100000 ))"
}

# Livre = ninguém atende em 127.0.0.1 nem em ::1 e dá para escutar em todas as interfaces.
porta_livre() {
  node -e '
    const net = require("net")
    const porta = Number(process.argv[1])
    const atende = (host) => new Promise((ok) => {
      const c = net.connect({ port: porta, host, timeout: 1000 })
      c.once("connect", () => { c.destroy(); ok(true) })
      c.once("timeout", () => { c.destroy(); ok(false) })
      c.once("error", () => ok(false))
    })
    Promise.all(["127.0.0.1", "::1"].map(atende)).then((r) => {
      if (r.includes(true)) process.exit(1)
      const s = net.createServer()
      s.once("error", () => process.exit(1))
      s.listen(porta, () => s.close(() => process.exit(0)))
    })
  ' "$1"
}

# Porta do Postgres compartilhado: a do container que já está no ar; senão a pedida; senão a primeira livre.
escolher_porta_pg() {
  local atual p
  atual=$(compose port db 5432 2>/dev/null | head -1 || true)
  if [ -n "$atual" ]; then
    PG_PORTA=${atual##*:}
    if [ -n "$PG_PEDIDA" ] && [ "$PG_PEDIDA" != "$PG_PORTA" ]; then
      msg "o Postgres compartilhado já está no ar na porta $PG_PORTA; BALCAO_PG_PORT=$PG_PEDIDA ignorado"
    fi
    return 0
  fi
  [ -z "$PG_PEDIDA" ] || return 0
  p=55432
  while [ "$p" -lt 55452 ]; do
    if porta_livre "$p"; then
      PG_PORTA=$p
      [ "$p" = 55432 ] || msg "porta 55432 ocupada por outro serviço; Postgres das cópias vai para a $p"
      return 0
    fi
    p=$((p + 1))
  done
  erro "nenhuma porta livre para o Postgres entre 55432 e 55451 (escolha uma com BALCAO_PG_PORT)"
  return 1
}

# Uma subida ou derrubada por vez na máquina: duas cópias subindo juntas não disputam porta nem container.
TRAVA="${TMPDIR:-/tmp}/balcao-$(id -u).trava"
travar() {
  local i=0 dono
  while ! mkdir "$TRAVA" 2>/dev/null; do
    dono=$(cat "$TRAVA/pid" 2>/dev/null || true)
    if [ "$i" -gt 5 ] && { [ -z "$dono" ] || ! kill -0 "$dono" 2>/dev/null; }; then
      rm -rf "$TRAVA"
      continue
    fi
    [ "$i" != 0 ] || msg "outra cópia está subindo ou descendo; esperando ..."
    [ "$i" -lt 600 ] || { erro "trava $TRAVA presa pelo processo $dono"; exit 1; }
    i=$((i + 1))
    sleep 1
  done
  echo $$ > "$TRAVA/pid"
  trap 'rm -rf "$TRAVA"' EXIT
  trap 'exit 130' INT TERM
}

# No Linux, os ticks do /proc (o lstart do ps oscila 1s); no macOS, o lstart.
inicio_do_pid() {
  if [ -r "/proc/$1/stat" ]; then
    sed 's/^.*) //' "/proc/$1/stat" 2>/dev/null | cut -d' ' -f20 || true
  else
    ps -o lstart= -p "$1" 2>/dev/null | tr -s ' ' || true
  fi
}

# O sistema reaproveita pids (depois de reiniciar a máquina, por exemplo): só vale se começou na hora anotada.
pid_e_da_copia() {
  local nome=$1 pid anotado agora
  pid=$(pid_de "$nome")
  [ -n "$pid" ] || return 1
  anotado=$(cat "$PIDS/$nome.inicio" 2>/dev/null || true)
  agora=$(inicio_do_pid "$pid")
  [ -z "$agora" ] || [ -z "$anotado" ] || [ "$agora" = "$anotado" ]
}

no_ar() { pid_e_da_copia "$1" && kill -0 "$(pid_de "$1")" 2>/dev/null; }

# O pid salvo e o lider do grupo; o grupo pode seguir vivo (filhos do tsx) mesmo sem o lider.
grupo_vivo() { [ -n "${1:-}" ] && { kill -0 -- "-$1" 2>/dev/null || kill -0 "$1" 2>/dev/null; }; }

pid_de() { [ -f "$PIDS/$1.pid" ] && cat "$PIDS/$1.pid" || true; }

carregar_estado() {
  [ -f "$ARQ_ESTADO" ] || return 1
  # shellcheck disable=SC1090
  . "$ARQ_ESTADO"
  # pasta copiada com cp -r traz o .balcao da original: portas e pids não são desta cópia
  [ "$BALCAO_COPIA" = "$RAIZ" ]
}

entre_aspas() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

salvar_estado() {
  mkdir -p "$ESTADO"
  cat > "$ARQ_ESTADO" <<EOF
# Gerado por scripts/subir.sh. Endereços desta cópia.
BALCAO_COPIA=$(entre_aspas "$RAIZ")
BALCAO_DB=$BALCAO_DB
BALCAO_API_PORT=$BALCAO_API_PORT
BALCAO_WEB_PORT=$BALCAO_WEB_PORT
BALCAO_PG_PORT=$PG_PORTA
BALCAO_API_URL=http://localhost:$BALCAO_API_PORT
BALCAO_WEB_URL=http://localhost:$BALCAO_WEB_PORT
BALCAO_DATABASE_URL=postgresql://balcao:balcao@localhost:$PG_PORTA/$BALCAO_DB
BALCAO_ANEXOS=$(entre_aspas "$ANEXOS")
EOF
}

# Escolhe um par de portas livres comecando num deslocamento derivado do id da copia.
alocar_portas() {
  if [ -n "${BALCAO_API_PORT_FIXA:-}" ] && [ -n "${BALCAO_WEB_PORT_FIXA:-}" ]; then
    BALCAO_API_PORT=$BALCAO_API_PORT_FIXA
    BALCAO_WEB_PORT=$BALCAO_WEB_PORT_FIXA
    return 0
  fi
  local inicio i n
  inicio=$(( $(id_da_copia) % VAGAS ))
  i=0
  while [ "$i" -lt "$VAGAS" ]; do
    n=$(( (inicio + i) % VAGAS ))
    if porta_livre $((API_BASE + n)) && porta_livre $((WEB_BASE + n)); then
      BALCAO_API_PORT=$((API_BASE + n))
      BALCAO_WEB_PORT=$((WEB_BASE + n))
      return 0
    fi
    i=$((i + 1))
  done
  erro "nenhum par de portas livre em $API_BASE-$((API_BASE + VAGAS - 1)) / $WEB_BASE-$((WEB_BASE + VAGAS - 1))"
  return 1
}

# Mata o grupo de processos iniciado pelo subir.sh (o pid salvo e o lider do grupo).
# Nunca por nome: pkill -f pega processos de outras copias.
parar() {
  local nome=$1 pid i
  pid=$(pid_de "$nome")
  if ! grupo_vivo "$pid" || ! pid_e_da_copia "$nome"; then
    rm -f "$PIDS/$nome.pid" "$PIDS/$nome.inicio"
    return 1
  fi
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  i=0
  while grupo_vivo "$pid" && [ "$i" -lt 20 ]; do
    sleep 0.5
    i=$((i + 1))
  done
  if grupo_vivo "$pid"; then
    kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
  fi
  rm -f "$PIDS/$nome.pid" "$PIDS/$nome.inicio"
  return 0
}
