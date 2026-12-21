[English](README.md) | **Tiếng Việt**

# Baton

**Bảng điều khiển chạy trên máy để dùng nhiều model[^models] cùng lúc, tự chuyển việc theo hạn mức.** Giao diện hiện chỉ hỗ trợ tiếng Việt[^lang].

![Baton - Chạy nhiều agent code, tự chọn agent còn quota](baton-cover.png)

## Bối cảnh
Mỗi tài khoản có hạn mức 5 giờ và hạn mức tuần riêng. Baton làm thay ba bước tốn thời gian hơn cả việc chính:
- **Chọn agent:** lấy agent còn hạn mức. Agent nào chạm hạn mức thì việc chuyển sang agent kế tiếp.
- **Mở phiên:** đúng thư mục, tách worktree git riêng khi cần, rồi theo dõi phiên.
- **Kiểm kết quả:** đối chiếu với danh sách "xong khi" của bạn trước khi báo xong.

![Tổng quan Baton - tự chuyển việc từ Claude Code sang Codex khi chạm ngưỡng](baton-board.png)

## Tính năng
- **Một bảng điều khiển nhiều agent:** hộp thoại hoặc terminal đầy đủ cho `claude`, `codex`, `agy`, `copilot` và mọi CLI mở hỗ trợ chuẩn **ACP** (như OpenCode cho DeepSeek, OpenRouter, Ollama hoặc Gemini CLI) thêm trực tiếp trong Cài đặt.
- **Đầu não chạy ngoài Baton:** hiển thị trạng thái cục bộ, dòng tin cuối và nút nhảy nhanh tới cửa sổ app desktop (Linux X11 / macOS) cho các phiên Claude hoặc Antigravity ngoài đang điều phối worker trên bảng.
- **Chọn agent theo hạn mức:** đọc mức dùng 5 giờ và mức dùng tuần của từng agent, rồi chọn theo thứ tự bạn đặt cho từng vai (worker, kiểm, đầu não). Agent mở ACP dùng theo API key nên không áp trần 5 giờ / 7 ngày.
- **Tài khoản dùng hạn chế quota:** đặt trần cho một tài khoản. Baton ngừng mở việc mới trước khi chạm trần và dừng phiên đang chạy trước khi vượt trần.
- **Đầu não và worker:** phiên đầu não lập kế hoạch và mở tối đa 4 phiên worker. Worker báo kết quả về qua hộp thư.
- **Nghiệm thu:** mỗi phiên có thể kèm danh sách "xong khi" và file bằng chứng để Baton kiểm. Phiên kiểm độc lập phải dùng agent khác với agent của worker.
- **Dùng tốt trên điện thoại:** chạy được khi mạng yếu (luồng tự nối lại, API nén), có thể gửi thông báo qua ntfy.
- **Máy từ xa (tuỳ chọn):** chạy việc nhẹ trên máy ảo hoặc môi trường phát triển qua SSH.

## Cài nhanh
- **Cần:** Linux hoặc macOS, Node.js 24 trở lên, tmux, git và ít nhất một CLI agent đã cài.
- **Đăng nhập:** đăng nhập trong Cài đặt của Baton.

```bash
git clone https://github.com/huybndc/baton-board.git
cd baton-board/web && npm ci && npm run build
cd ../core && npm start
```
Mở http://127.0.0.1:6856.

## Cấu hình
- **Thư mục trạng thái:** `~/.mulmoterminal/`[^mulmo].
- **Chính sách:** `baton-policy.json` trong thư mục đó, ví dụ tối thiểu:

```json
{
  "agents": { "claude": { "threshold": 90 }, "codex": { "threshold": 80 } },
  "accounts": [
    { "agent": "claude", "id": "work", "label": "Work", "home": "~/.claude-work", "quotaLimited": true }
  ],
  "roleOrder": { "worker": ["codex", "claude", "antigravity", "copilot"] }
}
```

| Biến | Dùng để |
|---|---|
| `PORT`, `HOST` | Địa chỉ lắng nghe (mặc định `127.0.0.1:6856`) |
| `BATON_HOME` | Thư mục trạng thái (mặc định `~/.mulmoterminal`) |
| `BATON_ALLOWED_HOSTS` | Thêm tên máy được vào bảng, ví dụ tên Tailscale |
| `GROQ_API_KEY` | Tuỳ chọn, tóm tắt ngắn thay đổi của phiên |

Tài liệu API đầy đủ: [`docs/BATON-API.md`](docs/BATON-API.md).

## Duyệt mockup (tuỳ chọn)
- Chạy [Prompting](https://github.com/huybndc/prompting-ui-mcp/blob/main/README.vi.md#kết-nối-thêm-studio) ở cổng 3000. Nếu dùng cổng khác, đặt `BATON_PROMPTING_PORT` trong Baton cho khớp.
- Agent kết nối với `prompting-studio` tự lưu mockup vào `UI_LAB_DIR/<dự án>/<tính năng>/`. Chỉ cần đặt `UI_LAB_DIR` trong Prompting nếu bạn muốn đổi thư mục mặc định `~/Desktop/UI Lab`.
- Để duyệt từ xa qua `tailscale serve`, thêm tài khoản vào `approvers` và tên máy Baton kèm cổng vào `allowedHosts` trong `.studio/mockup-auth.json` của Prompting.

## An toàn
- **Quyền chạy:** Baton chạy agent bằng quyền của tài khoản máy bạn.
- **Nơi mở:** chỉ trên máy mình hoặc sau mạng riêng như Tailscale, không mở ra Internet.
- **Truy cập từ máy khác:** qua proxy như `tailscale serve` thì phải nhập mật khẩu. Mật khẩu chỉ đặt được trên chính máy chạy Baton. Mỗi thiết bị nhớ đăng nhập 30 ngày, nhập sai nhiều lần thì bị khoá tạm.
- **Tài khoản agent:** mỗi CLI agent chạy theo điều khoản của nhà cung cấp, hãy dùng tài khoản bạn được phép dùng.

## Đóng góp
Bạn cứ mở issue hoặc pull request, nhớ ký commit (`git commit -s`, DCO).

## Phát triển
```bash
cd core && npm test && npm run typecheck
cd web && npm test
```

## Ghi nguồn
- [MulmoTerminal](https://github.com/receptron/mulmoterminal) của Receptron (MIT): dự án Baton bắt nguồn.
- [Orca](https://github.com/stablyai/orca) (MIT): tham khảo giao diện chat.
- [Lucide](https://lucide.dev) (ISC): icon.
- [Geist](https://github.com/vercel/geist-font) (OFL): font.

Chi tiết ở [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Tác giả
Quang Huy Dao at Chung-Ang University - huybndc@gmail.com

## Giấy phép
[Apache License 2.0](LICENSE)

[^models]: Hiện mới test với Claude, Codex, Antigravity và Copilot.
[^lang]: Bản tiếng Anh của giao diện sẽ làm sau.
[^mulmo]: Tên này có từ MulmoTerminal, dự án Baton tách ra.
