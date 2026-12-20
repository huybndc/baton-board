import json
from pathlib import Path

P = "/home/dev/projects"
RULES = "Không push, không deploy, không mở PR, không đụng .env*, không tắt tmux -L mulmoterminal. Xong báo ngắn: đã làm gì, kết quả kiểm, việc nào chờ Huy."


def kit(slug, name, blocks, on=False):
    return {"id": "appkit-" + slug, "on": on, "slug": slug, "name": name, "blocks": blocks}


queue = [
    kit("chat-ai", "Chat AI", "bong bóng chat, trả lời dạng stream, đính kèm file, nút giọng nói, danh sách hội thoại", True),
    kit("hoc-tap", "Học tập", "flashcard, quiz, đề thi thử, tiến độ theo môn, đồng hồ đếm giờ", True),
    kit("dieu-phoi-agent", "Điều phối agent", "terminal, log, diff, thanh hạn mức, thẻ phiên, hộp duyệt lệnh", True),
    {"id": "baton-spawn-retry", "on": True, "cwd": P + "/baton_old/core", "task": "spawn-retry", "base": "main",
     "prompt": "Repo Baton core/ (worktree riêng, tách từ main). Đọc ../HANDOFF.md phần cuối, src/ phần mở phiên và test trước.\n"
               "Lỗi: đóng phiên cuối cùng rồi mở ngay phiên mới có thể báo 'tmux could not start the session' (nghi tmux server đang thoát). "
               "Tái hiện bằng test trên socket tmux riêng để test, sửa bằng cách thử mở lại một lần, thêm test. npm test và npx tsc --noEmit đạt. Commit trên nhánh hiện tại.\n"
               "Không sửa web/, không nạp lại server live 34567, không merge. " + RULES},
    {"id": "prompting-studio-nav", "on": True, "cwd": P + "/Prompting", "task": "studio-nav", "base": "feat/draft-persist",
     "prompt": "Repo Prompting (worktree riêng). Đọc AGENTS.md, PROGRESS.md phần cuối.\n"
               "Lỗi đã ghi: đang ở /studio mà chọn mục điều hướng trong Ctrl+K (ví dụ 'Lắp ráp giao diện') thì URL đổi nhưng tab không đổi; link tới ảnh đã lưu dùng cùng cơ chế, chưa kiểm. "
               "Kiểm còn lỗi không; nếu còn thì sửa logic (không đổi bố cục, màu, chữ), thêm test. npm test, npx tsc --noEmit, npm run build đạt. Thử trên cổng khác 3000. Ghi PROGRESS.md, commit trên nhánh hiện tại, không merge.\n"
               "Việc nào cần đổi giao diện thì chỉ liệt kê. " + RULES},
    {"id": "beta-verify", "on": True, "cwd": P + "/beta_old", "worktree": False,
     "prompt": "Dự án Beta (thư mục beta_old). Đọc AGENTS.md, HANDOFF.md. Repo chưa có commit: không commit, không sửa code.\n"
               "Việc: 1) chạy test Python, test JS, behavior evals theo HANDOFF mục 1. 2) Kiểm server đang chạy đã có GET /api/memories chưa (chỉ đọc). "
               "Nếu có: chụp app thật so với _Selected-laptop-08 và _Selected-laptop-09, lưu ảnh 'App thật' vào đúng thư mục UI Lab đó, ghi chỗ khác. Nếu chưa: ghi rõ Huy cần khởi động lại qua Launcher.\n"
               "Không tắt hay khởi động lại tiến trình nào, không xoá hay chuyển file trong UI Lab, không đổi model 3D (chờ Huy duyệt). " + RULES},
    kit("ghi-am-phu-de", "Ghi âm và phụ đề", "sóng âm, bản ghi song ngữ, khung tóm tắt, nút ghi"),
    kit("ghi-chu", "Ghi chú", "editor, cây thư mục, canvas, tìm kiếm"),
    kit("cong-viec", "Quản lý công việc", "Kanban, lịch tháng, timeline"),
    kit("dat-lich", "Đặt lịch", "chọn ngày giờ, xác nhận, danh sách lịch hẹn"),
    kit("quan-tri", "Quản trị và CRM", "bảng dày, bộ lọc, báo cáo"),
    kit("giai-tri", "Nghe nhạc và xem video", "trình phát, danh sách phát, podcast"),
    kit("suc-khoe", "Sức khoẻ và thể thao", "vòng tiến độ, nhật ký tập"),
    kit("ban-do", "Bản đồ và giao hàng", "bản đồ, theo dõi đơn, đặt xe"),
    kit("onboarding", "Game, onboarding, trả phí", "các bước giới thiệu, paywall, màn game"),
    kit("ipad", "Bố cục iPad", "khung iPad hai cột và ba cột cho các bộ đã có"),
    kit("desktop", "App desktop và widget", "thanh menu, cửa sổ phụ, widget"),
    kit("tien-ich", "Tiện ích trình duyệt", "popup, thanh bên, trang cài đặt"),
    kit("cli", "CLI và TUI", "dòng lệnh, bảng terminal, tiến trình"),
    kit("dong-ho", "Đồng hồ", "mặt đồng hồ, thông báo, thao tác nhanh"),
]
queue.insert(3, {'id': 'alpha-test-do', 'on': True, 'cwd': '/home/dev/projects/work/alpha_app', 'task': 'fix-red-e2e', 'base': 'origin/main', 'prompt': 'Repo Alpha (worktree riêng, tách từ origin/main). Đọc AGENTS.md. Chạy npm ci nếu thiếu node_modules; chạy e2e với E2E_PORT=5197.\nHuy yêu cầu: lỗi lặp lại nhiều lần do chập chờn hoặc môi trường thì đổi hoặc xoá bài test. 8 bài đang đỏ cả trên main (WSL): 5 bài tests/e2e/home-invite.spec.js và import-file.spec.js:288 thiếu binary Playwright WebKit (cho skip có lý do khi thiếu binary, không tải gì); audit-fixes.spec.js:47 đo 120,75px so ngưỡng 120 (nới ngưỡng đủ dùng); ipad-layout.spec.js:61 chưa rõ: tìm nguyên nhân, đổi hoặc xoá nếu do test; nếu là lỗi app thật thì không xoá, chỉ báo.\nKiểm: npm run gate -- --all xanh; ghi DECISIONS.md bài đã đổi/xoá và lý do. Commit trên nhánh hiện tại.\nKhông sửa code app, không push, không deploy, không mở PR, không đụng .env*, không đụng nhánh codex/chatbot_cachtraloi, không tắt tmux -L mulmoterminal. Xong báo ngắn.'})
Path(__file__).with_name("queue.json").write_text(json.dumps(queue, ensure_ascii=False, indent=1), encoding="utf-8")
