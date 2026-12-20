#!/usr/bin/env bash
# Bật các việc nền của Baton nếu chưa chạy (gọi từ baton-live.sh serve, chạy lại nhiều lần không sao).
#   baton-queue          hàng đợi Antigravity (run_queue.py)
#   uilab-sync           chép UI Lab sang máy từ xa mỗi phút
#   appkit-autoapprove   chỉ khi còn file autoapprove.py
unset TMUX
Q=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
up() { tmux has-session -t "$1" 2>/dev/null || { tmux new-session -d -s "$1" "$2" && echo "$(date '+%d/%m %H:%M:%S') bật $1" >> "$Q/helpers.log"; }; }
up baton-queue "cd $Q && python3 -u run_queue.py 2>&1 | tee -a queue.log"
[ -x "$HOME/bin/uilab-sync.sh" ] && up uilab-sync "$HOME/bin/uilab-sync.sh --loop"
up quota-guard "python3 -u $Q/quota_guard.py"
[ -f "$Q/autoapprove.py" ] && up appkit-autoapprove "python3 $Q/autoapprove.py; rm -f $Q/autoapprove.py"
exit 0
