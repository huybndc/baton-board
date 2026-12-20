#!/usr/bin/env bash
# Baton for everyday use: one process, one port. core/ serves the API (/api) and the built GUI (web/dist)
# on 6856 (BATON_PORT to change it).
#
#   baton-live.sh start            start it (tmux session "baton-live", window "server")
#   baton-live.sh stop             stop it (agent cells keep running in tmux -L mulmoterminal)
#   baton-live.sh update           rebuild web/ (live at once); restart core only when no chat/job is busy
#   baton-live.sh verify [--skip-iphone]  build, safely restart, check health, desktop, iPhone and Recipe
#   baton-live.sh busy             list busy chats/jobs (empty = safe to restart core)
#   baton-live.sh status           what is running, on which commit
#   baton-live.sh dev              vite dev server (hot reload, :5173) in front of the running core
#
# The old MulmoTerminal backend app/ was removed 2026-11-29 (git bundle kept in Huy's backup).
#
# The server does NOT reload when files change. Agents' cells survive a restart: they live in tmux.
set -euo pipefail
unset TMUX

ROOT=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
WEB=$ROOT/web
CORE=$ROOT/core
SESSION=baton-live
PORT=${BATON_PORT:-6856}
API=http://127.0.0.1:$PORT
# Node >= 24 (core/package.json engines): nvm's newest v24 if present, else whatever node is on PATH.
NODE24=$(ls -d "$HOME"/.nvm/versions/node/v24*/bin 2>/dev/null | sort -V | tail -1 || true)
export PATH="${NODE24:+$NODE24:}$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"

server_dir() { echo "$CORE"; }
server_cmd() { echo "node src/server.ts"; }
# Tên máy Tailscale mà core nhận ở header Host (chặn DNS rebinding, xem core/src/server.ts hostAllowed).
ALLOWED_HOSTS=${BATON_ALLOWED_HOSTS:-$(tailscale status --self --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).Self.DNSName.replace(/\.$/,""))}catch{}})' || true)}

build() {
  # build-info.json (ai nạp, đổi gì) cho thẻ "Có bản mới"; core trả ở /api/build-info.
  (cd "$WEB" && npm run build && node scripts/build-info.ts "$CORE")
}

start() {
  [ -d "$WEB/dist" ] || build
  if tmux has-session -t "$SESSION" 2>/dev/null; then
    echo "already running"
    return
  fi
  tmux new-session -d -s "$SESSION" -n server -c "$(server_dir)" \
    "BATON_ALLOWED_HOSTS=$ALLOWED_HOSTS PORT=$PORT $(server_cmd) 2>&1 | tee -a /tmp/baton-live-server.log"
  echo "Baton: http://localhost:$PORT  (core: /api + web/dist)"
}

stop() {
  tmux kill-session -t "$SESSION" 2>/dev/null || true
}

# Chat đang làm/chờ duyệt hoặc việc nền đang chạy: in ra từng dòng. Core tắt thì coi như rảnh.
# Khởi động lại core giết tiến trình của các chat và việc này (4/12: một lượt Claude chết giữa Bash).
busy() {
  # JSON goes through temp files: env vars overflow ARG_MAX when the chat list is large (8/12 "Argument list too long").
  local chats jobs
  chats=$(mktemp) jobs=$(mktemp)
  curl -fsS --max-time 3 "$API/api/chat/sessions" > "$chats" 2>/dev/null || echo '{}' > "$chats"
  curl -fsS --max-time 3 "$API/api/jobs?limit=200" > "$jobs" 2>/dev/null || echo '{}' > "$jobs"
  CHATS="$chats" JOBS="$jobs" node -e '
    const fs = require("fs");
    const p = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return {}; } };
    for (const c of p(process.env.CHATS).sessions ?? [])
      if (c.state === "working" || c.state === "waiting" || c.background > 0) console.log(`chat ${c.id.slice(0, 8)} ${c.agent} ${c.background > 0 ? `${c.background} lệnh nền` : c.state}: ${c.title ?? ""}`);
    for (const j of p(process.env.JOBS).jobs ?? [])
      if (j.status === "running") console.log(`việc ${j.id.slice(0, 8)} ${j.agent} đang chạy`);
  '
  local rc=$?
  rm -f "$chats" "$jobs"
  return $rc
}

# core đọc web/dist mỗi lượt tải, nên web mới có hiệu lực ngay sau build, không cần khởi động lại.
update() {
  build
  local b
  b=$(busy)
  if [ -n "$b" ]; then
    echo "Đã nạp web mới. Core giữ nguyên vì đang bận (khởi động lại sẽ ngắt các lượt này):"
    echo "$b"
    echo "Chạy lại 'baton-live.sh update' khi xong."
    exit 3
  fi
  if tmux has-session -t "$SESSION" 2>/dev/null; then
    tmux respawn-window -k -t "$SESSION:server"
    echo "Đã nạp web mới và khởi động lại core."
  elif systemctl --user is-active --quiet baton.service 2>/dev/null; then
    systemctl --user restart baton.service
    echo "Đã nạp web mới và khởi động lại core (baton.service)."
  elif ss -ltnH "( sport = :$PORT )" 2>/dev/null | grep -q .; then
    echo "Đã nạp web mới. Core đang chạy bằng 'serve' ngoài systemd: khởi động lại nó để nạp core mới."
  else
    start
  fi
}

verify() {
  if (( $# > 1 )) || [[ $# == 1 && $1 != --skip-iphone ]]; then
    echo "usage: $0 verify [--skip-iphone]" >&2
    return 2
  fi
  local out
  umask 077
  mkdir -p "$HOME/.local/state/baton-verify"
  out=$(mktemp -d "$HOME/.local/state/baton-verify/$(date +%Y%m%d-%H%M%S)-XXXXXX")
  echo "Bằng chứng - $out"
  if ! build >"$out/build.log" 2>&1; then
    printf 'Bước | Kết quả | Chi tiết\nBuild | LỖI | %s/build.log | %s\n' "$out" "$API" | tee "$out/summary.txt"
    return 1
  fi
  RECIPE_CONFIG="$HOME/.local/state/browser-recipes/config-main.json" \
    e2e-queue node "$CORE/bin/verify.mjs" "$API" "$out" "$SESSION" "$@"
}

serve() {
  # Chỉ một bản (28/11: 3 bản serve chạy trùng bị kẹt, đốt ~2.5 nhân CPU trong nhiều giờ).
  exec 9>/tmp/baton-live-serve.lock
  if ! flock -n 9; then echo "baton-live serve đã chạy (khoá /tmp/baton-live-serve.lock) - không chạy trùng."; exit 0; fi
  if ss -ltnH "( sport = :$PORT )" 2>/dev/null | grep -q .; then
    echo "Cổng $PORT đã có server (vd. tmux baton-live) - không chạy trùng."; exit 0
  fi
  [ -d "$WEB/dist" ] || build
  # 9>&- : tiến trình con không giữ khoá, để serve chết thì lần sau vẫn mở được.
  # shellcheck disable=SC2046
  (cd "$(server_dir)" && exec env BATON_ALLOWED_HOSTS="$ALLOWED_HOSTS" PORT="$PORT" $(server_cmd) >> /tmp/baton-live-server.log 2>&1) 9>&- &
  srv_pid=$!
  # Việc nền (hàng đợi, đồng bộ UI Lab): bật sau khi máy khởi động, kiểm lại mỗi 5 phút.
  # BATON_NO_HELPERS=1 bỏ qua (systemd unit mặc định tắt cho tới khi Huy bật lại hàng đợi).
  if [ "${BATON_NO_HELPERS:-0}" = 1 ]; then
    (while true; do sleep 3600; done) 9>&- &
  else
    (sleep 15; while true; do "$ROOT/queue/helpers.sh" >/dev/null 2>&1; sleep 300; done) 9>&- &
  fi
  helpers_pid=$!
  # Dọn một lần, không gọi `wait` trong trap (bản cũ kẹt vòng lặp ở đây, SIGCHLD bị chặn).
  cleanup() {
    trap - INT TERM HUP EXIT
    pkill -P "$helpers_pid" 2>/dev/null || true
    kill "$srv_pid" "$helpers_pid" 2>/dev/null || true
  }
  trap cleanup INT TERM HUP EXIT
  wait "$srv_pid" || true
}

case "${1:-status}" in
  start) start ;;
  stop) stop ;;
  serve) serve ;;
  update) update ;;
  verify) shift; verify "$@" ;;
  busy) busy ;;
  dev) cd "$WEB" && exec env BATON_API_URL="$API" ./node_modules/.bin/vite ;;
  status)
    echo -n "core:    "; git -C "$ROOT" log -1 --format='commit %h %s (%cr)' -- core 2>/dev/null || echo "not created"
    echo -n "web:     "; git -C "$ROOT" log -1 --format='commit %h %s (%cr)' -- web 2>/dev/null || echo "not created"
    tmux has-session -t "$SESSION" 2>/dev/null && echo "tmux: running" || echo "tmux: stopped"
    ;;
  *) echo "usage: $0 start|stop|serve|update|verify|busy|status|dev" >&2; exit 2 ;;
esac
