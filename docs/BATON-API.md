# Baton — API backend cho frontend mới

> Tài liệu bên dưới ghi API của `app/` cũ. Core hiện tại có thêm contract sau:
>
> `GET http://127.0.0.1:6856/api/pub/snapshot` (chỉ gọi thẳng trên máy; qua proxy như `tailscale serve` trả 404) trả `{schemaVersion:1, source:"baton", generatedAt, health:{baton:"ok"|"stale"|"unavailable"}, items:[{id, kind:"agent-session", status, agent, attention, title?, project?, activityAt?, startedAt?}]}`. Thời gian là RFC 3339 UTC; `status` là `working|waiting|idle|unknown`, `agent` là loại agent được hỗ trợ hoặc `null`, `attention` là `approval|quota|error|null`. Hộp thoại dùng cùng trạng thái và thời điểm hoạt động với `/api/sessions/active?detail=1`. Terminal lấy trạng thái từ màn hình và thời điểm hoạt động từ tmux. Khi tmux chưa chạy, số terminal là 0. Nếu gặp lỗi đọc, core trả `stale` khi còn đọc được một phần và `unavailable` khi không đọc được phiên nào.
>
> Status `/api/baton/status` thêm `resetAt` (UTC ISO hoặc null) và `resetSource` (`measured|table|estimated` hoặc null) cho mỗi tài khoản. Snapshot v1 thêm `quotaResets: [{key,resetAt,resetSource}]`, gồm cả Standby; không chứa đường dẫn hay nội dung nguồn. Core đọc file SOT lúc chạy, đường dẫn đổi qua `BATON_RESET_SCHEDULE` (mặc định `~/agent-notes/standards/workflow/agent-reset-schedule.md`). Mốc đo còn hiệu lực thắng bảng; mốc quá hạn chuyển sang lịch tuần kế tiếp từ bảng, Agy ghi `estimated`; file thiếu/hỏng và không có số đo trả null. UI dùng KST.

> Snapshot chỉ đọc. Mỗi phiên có thể kèm tên dự án và tiêu đề tự đặt hoặc tự tạo từ yêu cầu đầu tiên. Snapshot không gửi toàn bộ lịch sử hay chi tiết lệnh đang chờ duyệt. Core chỉ cho phép kết nối loopback; proxy Vite từ chối `/api/pub/`, vì vậy PUB phải gọi core trực tiếp. Endpoint không tự xác thực các tiến trình cục bộ.

## Thông báo ntfy trên iPhone

Core dùng chung lượt quét 10 giây với bộ theo dõi hạn mức. Bạn có thể đóng hết tab Baton. Trên iPhone, theo dõi đúng topic Baton của bạn trên ntfy.sh và bật Tailscale để mở liên kết.

Baton chỉ nhắc khi vẫn còn việc chờ bạn. Mặc định, sau 90 phút kể từ lúc phát hiện việc cũ nhất còn chờ, core gom mọi việc tồn đọng vào **một tin mức thường (3)**. Nếu bạn xử lý hết trước đó, điện thoại sẽ im lặng. Sau mỗi tin, bộ đếm bắt đầu lại cho các việc còn chờ. Đặt `BATON_NTFY_DIGEST_MIN` cho tiến trình core để đổi chu kỳ. Giá trị hợp lệ là số phút nguyên từ 60 đến 120. Giá trị khác dùng 90 phút.

| Loại việc | Điều kiện còn chờ |
|---|---|
| Duyệt lệnh | Terminal hoặc hộp thoại vẫn chờ duyệt đúng lệnh đó. |
| Câu hỏi | Phiên còn nút chọn hoặc kế hoạch còn câu chưa trả lời. Với phiên con, chỉ tính từ lúc không còn cấp trên theo dõi. |
| Nghiệm thu | Báo cáo cần sửa còn chờ quyết định. Đợt tự nghiệm thu đạt được báo trực tiếp cho đầu não. Chỉ nhắc kết quả đạt dự phòng nếu đầu não không nhận được và vẫn cần bạn xử lý. |
| Hạn mức | Mọi tài khoản của một agent đều bị chặn vì hạn mức. Standby, đăng xuất và thiếu số đo không tính là hết hạn mức. |
| Lỗi | Phiên vẫn lỗi, lượt hộp thoại lỗi hoặc CLI mới thoát với mã lỗi. |

- Mỗi lượt quét, core loại việc đã xử lý, phiên đã đóng, lưu trữ hoặc bàn giao. Core kiểm tra cả cấp trên đang làm việc, chạy lệnh nền hay nghe hộp thư ngoài Baton. Câu hỏi của đầu não độc lập vẫn tính vào tin nhắc.
- Tin có dạng “Baton - Còn 3 việc chờ bạn”. Mỗi dòng ghi mã phiên ngắn và loại việc, hoặc tên agent hết hạn mức. Nếu danh sách quá dài, dòng cuối ghi số việc còn lại. Một việc thì mở thẳng phiên hoặc Cài đặt, nhiều việc thì mở bảng Baton.
- Tin không chứa lệnh, nội dung câu hỏi, tiêu đề phiên, tên tài khoản hay đường dẫn tệp. Core lưu dấu nhận diện, thời điểm và kết quả đang chờ trong `BATON_HOME/ntfy-state.json` trước khi gửi để tránh gửi trùng.
- Trong `~/.mulmoterminal/baton-policy.json`, `ntfy.ntfyTopic` là topic riêng dạng `baton-` thêm 16 ký tự ngẫu nhiên. Giữ kín tên này. Đặt chuỗi rỗng để tắt. Core vẫn đọc cấu hình cũ trong `secretary` khi thiếu khoá mới.
- `ntfy.publicUrl` mặc định là `https://baton.example.ts.net:8443/`. Bản có bộ lọc ưu tiên `ntfy.publishUrl`, sau đó đến `ntfy.ntfyBaseUrl`, mặc định `https://ntfy.sh`. Khi còn chạy bản cũ, đặt `publishUrl` là `https://ntfy.sh` và `ntfyBaseUrl` là `http://127.0.0.1:0` để bản cũ không gửi nội dung lệnh ra ngoài.

## Cập nhật bảng qua SSE - core C1

Mỗi tab mở một `EventSource("/api/events")` cùng nguồn với web. Route `GET` này dùng cùng điều kiện đăng nhập với danh sách phiên. Khi kết nối mở, web đọc trạng thái hiện tại qua HTTP. Sau đó core chỉ báo những nhóm cần đọc lại. Ví dụ khi terminal chờ duyệt lệnh, web nhận một khung `message` dạng sau.

```text
data: {"topics":["sessions","approvals"]}

```

| Nhóm | Thay đổi | Web đọc lại |
|---|---|---|
| `sessions` | Mở, đổi trạng thái, đổi tên, sắp xếp, lưu trữ, đóng hoặc thoát terminal | `/api/sessions/active?detail=1&screens=1` |
| `chats` | Mở, đóng, đổi trạng thái, tin mới hoặc lệnh nền của hộp thoại | `/api/chat/sessions` |
| `approvals` | Yêu cầu duyệt xuất hiện, đổi hoặc kết thúc | Theo nhóm đi kèm là `sessions` hoặc `chats` |
| `quota` | Số đo, cấu hình, tài khoản hoặc số phiên dùng tài khoản thay đổi | `/api/rate-limits` và `/api/baton/status` |
| `conductor` | Core lưu kết quả theo dõi, kiểm hoặc quyết định nghiệm thu | `/api/conductor` |
| `plans` | Kế hoạch thay đổi, kể cả khi ghi trực tiếp vào thư mục `plans` | `/api/plans` |

- Với `detail=1&screens=1`, phản hồi danh sách phiên thêm `order` (thứ tự ghim cả terminal và hộp thoại) và `screens` (nội dung ANSI theo ID của tối đa 16 hàng đầu bảng). Bỏ `screens=1` để giữ phản hồi cũ.
- Core dùng chung một lượt đọc tmux mỗi 400 ms khi có người nghe, gom thay đổi trong 40 ms. Luồng bảng chỉ gửi tên nhóm. Chữ đang gõ trong terminal và nội dung từng đoạn chat tiếp tục qua luồng riêng của từng phiên.
- Core phát `event: ping` mỗi 15 giây. Web coi luồng mất kết nối khi gặp lỗi hoặc im 45 giây. Web thử nối lại sau 1 giây, tăng gấp đôi tới 30 giây. Trong lúc mất luồng, web hỏi lại dữ liệu mỗi 30 giây.
- Luồng không lưu lịch sử. Mỗi lần kết nối lại, web dừng hỏi định kỳ và đọc lại toàn bộ trạng thái để lấy cả thay đổi trong lúc mất mạng.

## Ký tên phiên — core hiện tại (5-12)

- `POST /api/sessions` và `POST /api/chat/sessions` từ agent/công cụ bắt buộc gửi `openedBy: {agent, sessionId?, name?, note?}`. `agent` không rỗng; `sessionId` là id phiên điều phối; `name` ≤60 ký tự, là tên nhóm ưu tiên trên bảng; `note` ≤120 ký tự. Thiếu/sai trả 400. Mở từ trình duyệt trên bảng mặc định ký "Huy"; agent không giả `Origin`. `/api/jobs` không thuộc yêu cầu này.
- `POST /api/sessions/sign` nhận `{ids:["<uuid phiên>"], openedBy:{agent, sessionId?, name?, note?}}`, trả `200 {ok:true, sessionIds:[...]}`. Ký cả tập hoặc không thay đổi gì. Agent chỉ ký phiên chưa có chữ ký; chỉ Huy trên bảng đổi chữ ký đã có.
- Lỗi: 400 khi body/id/chữ ký sai; 404 khi không có phiên; 409 khi phiên đã ký (đối với agent), tạo vòng hoặc quá 3 cấp. Muốn gom nhóm cũ thì sao chép nguyên `openedBy` từ phiên cùng nhóm, không tạo id đầu não mới. Không mở lại phiên đã đóng.
- `GET /api/sessions/active?includeArchived=1&detail=1` trả cả phiên lưu trữ, kèm `openedBy`, `live`, `archived`, `ended`; dùng để kiểm trước và sau khi ký.
- Nguồn: `core/src/server.ts`, `core/src/sessions.ts`, `core/src/chatRoutes.ts`. Các mục sau giữ tham chiếu API MulmoTerminal cũ.

- Nguồn: code trong `app/`, nhánh `feat/cockpit-lite`, commit `4f3f42f` (26/11/2026, 20:49), cộng thay đổi chưa commit lúc 20:54.
- Phần ghi `[chưa commit]` còn có thể đổi.
- Đường dẫn file tính từ `app/`.
- Đã đối chiếu một phần bằng `GET` trên server `127.0.0.1:34567`. Không gọi route ghi.
- Code đang được phiên khác sửa. Xem mục 15 trước khi nối.

## Mở phiên mới và nhận chữ trực tiếp (C3)

`POST /api/sessions` nhận `kind:"dialog"` hoặc `kind:"terminal"`. Bỏ `kind` thì mở hộp thoại. Chỉ gửi `kind:"terminal"` khi muốn mở tmux. Giá trị khác trả 400. Phiên đang có giữ nguyên loại. Hai loại dùng chung `openedBy`, giới hạn ba cấp, `role`, `agent:"auto"`, `account`, `model`, `effort`, `trust`, `worktree`, `accept` và `taskId`. Core kiểm đường dẫn bằng chứng theo worktree sắp tạo. `run:false` lưu đề bài và chưa chạy lượt nào. Phản hồi 200 gồm `kind`, `sessionId`, `level`, `agent`, `accountId`, `cwd`, `worktree`, `seedRuns` và nếu có thì thêm `autoPick`, `judged`.

### Cách nối giao diện

Quy tắc mặc định áp dụng khi mở phiên mới. Nối lại từ Lịch sử bằng `historyKey` vẫn cần `kind:"terminal"` theo C4. Việc một lần qua `POST /api/mac/jobs` dùng `kind:"read"` (mặc định) hoặc `kind:"edit"`.

| Thao tác | Yêu cầu | Kết quả cần đọc |
|---|---|---|
| Giao việc cho đầu não mới | `POST /api/sessions`, có thể bỏ `kind`. Gửi `role:"head"` cho đầu não độc lập | `sessionId`, `kind`, `fallbackReason` nếu có |
| Mở phiên mới và Hỏi nhanh | `POST /api/chat/sessions` kèm `kind:"dialog"` dùng chung cách mở với `/api/sessions`. Hỏi nhanh gửi `cwd` là thư mục `~/projects/_scratch` đã mở rộng | Đọc loại phiên thực tế như trên. API chat cũ bỏ `kind` chỉ cấp ID hộp thoại |
| Mở bằng Terminal | `POST /api/sessions` kèm `kind:"terminal"` | `kind:"terminal"`, không có lý do chuyển |
| Bàn giao | `POST /api/head/<id>/handoff` không ghi `kind` cho đầu não mới hoặc gửi `sessionId` đích có sẵn | Loại phiên đích, `briefDelivered`, `briefPath` |

- Điều hướng theo **phản hồi**. Với `dialog`, mở `/chat/<id>` và đọc `GET /api/chat/sessions/<id>/events?since=<seq>` qua EventSource. Dùng 0 khi chưa có lịch sử hoặc số thứ tự cuối của bản chụp. Khung `message` chứa JSON có `seq`, `t` và nội dung. Ghép tạm `text_delta`, thay phần tạm bằng `text` khi có bản đầy đủ. Chỉ bản đầy đủ được phát lại. Khung `status` cho biết trạng thái và số lệnh nền. `/api/events` chỉ báo thay đổi trên bảng.
- Với `terminal`, mở `/session/<id>?tab=terminal` bằng chính ID đã nhận. Không gửi lại đề bài. Khi thiếu driver hoặc CLI không liệt kê giao thức cần thiết trong `--help` (Claude và Antigravity dùng stream-json, Codex dùng app-server, Copilot dùng --acp), core chọn terminal trước khi tạo worktree và lưu `fallbackReason` trong phản hồi cùng hàng phiên. Claude cần thêm `--include-partial-messages`. Lỗi hạn mức, đăng nhập, lệnh đã chạy hoặc lỗi đọc trợ giúp không kích hoạt chuyển loại. Core trả 409 nếu việc chuyển sang terminal tự duyệt sẽ bỏ chế độ hạn chế đã yêu cầu.
- Sau khi nối giao diện mới, truyền trực tiếp `kind:"terminal"` ở nút Terminal và đọc `kind` trước khi chuyển trang. Có thể bỏ phần tương thích trong `batonApi` và `chatApi` khi hai chỗ gọi cũ đã đổi.

- Dùng UUID thô khi gọi API. `GET /api/sessions/active?detail=1` trả cả hộp thoại, có `kind:"dialog"`, `attention`, `tail`, `background` và `turnComplete`. Thêm `&kind=terminal` để chỉ lấy terminal. Bảng web lấy hộp thoại riêng từ `/api/chat/sessions`.
- `GET /api/chat/sessions/<id>` trả các sự kiện. Gửi tin qua `POST .../messages {text}`, dừng qua `POST .../interrupt`. Hộp duyệt dùng `approval` đang chờ của phiên, gửi `POST .../permission {reqId,seq,allow}`. Nếu yêu cầu đã đổi, core trả 409. Antigravity chạy không giao diện không hỏi quyền từng lệnh.
- `GET /api/session/<id>/usage` đọc số token do driver lưu. Claude, Antigravity và Copilot cộng theo lượt. Codex dùng số cộng dồn mới nhất. `total` không tính `cache_read`. `GET /api/session/<id>/report` trả lời cuối, token và thay đổi Git. `DELETE /api/sessions/<id>?unlessChecking=1` giữ phiên khi đang kiểm và trả 409.
- Khi Standby tắt, chọn đích danh tài khoản Claude hạn chế quota trên bảng hoặc gửi cả `agent:"claude"` và `account:"capped1"` (ví dụ) đến `POST /api/sessions` hoặc `POST /api/chat/sessions` thì được mở hộp thoại và gửi tin dù thiếu số đo. Nếu Baton tự chọn agent hoặc tài khoản, kể cả `agent:"auto"` kèm `account`, vẫn cần số đo mới cho cả 5 giờ và tuần. Standby bật thì chặn. Thông thường, chỉ cần một cửa sổ chạm ngưỡng riêng hoặc 80% là dừng nhận việc. Ở 83%, driver dừng ngay khi nhận số đo và `queue/quota_guard.py` ngắt các phiên cùng tài khoản, kể cả hộp thoại chờ duyệt và lệnh nền. Khoảng đệm tới 85% phụ thuộc độ trễ số đo và lượng token đã dùng trước lúc nhận số.
- Riêng `claude:capped1` hạn chế quota, từ 20:00 Thứ Năm đến trước 00:00 Thứ Sáu theo giờ Seoul, quota tuần cho phép mở, tiếp tục và khôi phục phiên dưới 100%. Chạm 100% hoặc Claude báo hết quota thì chặn. Quota 5 giờ giữ nguyên. Trong `GET /api/baton/status`, `threshold` vẫn là ngưỡng gốc, `sevenDayThreshold` là ngưỡng nhận việc theo tuần và `sevenDayStop` là ngưỡng ngắt theo tuần của Claude hạn chế quota. `usedPercent` vẫn là số cao nhất trong hai cửa sổ nếu có số đo mới.

## Giao việc và chốt nhánh bằng script (S1 và S2)

Chạy từ gốc kho Baton. Đặt `BATON_API_URL` khi dùng core thử. Đầu não kiểm hạn mức trước khi giao việc và ghi trong đề bài đường dẫn file kết luận mà phiên kiểm phải tạo.

- `python3 core/bin/dispatch.py brief.txt --title "Baton - Sửa lỗi lưu phiên" --worktree save-session --evidence docs/evidence/save-session-review.md` lấy chữ ký theo `BATON_SESSION_ID`, mở worktree mới và gửi `accept` gồm tiêu chí, file kết luận và `review:false` cho việc có phiên kiểm riêng. Mặc định Baton chọn worker. Dùng `--agent` để chỉ định.
- Dòng đầu trên stdout là ID worker sau khi thấy lượt hộp thoại chạy hoặc core nhận diện footer bận qua `/api/activity`. Thêm `--watch` để chạy tiếp `watch.py`. Nếu phiên đã mở nhưng chưa xác nhận được, đọc ID trên stderr và kiểm tra phiên đó trước khi giao lại.
- `python3 core/bin/finish.py "$worker" --evidence docs/evidence/save-session-review.md --dry-run` xem trước với ID worker đã nhận. File trong commit của worker cần có dòng `Kết luận: ĐẠT` hoặc ghi riêng `ĐẠT` ở dòng đầu. Script đối chiếu file với phiên kiểm con đã đạt trên bảng, kiểm nhánh chứa `main`, hai thư mục sạch và các nhánh trên origin khớp. Xem trước không chạy test, gửi tin, đóng phiên hay đổi nhánh.
- Chỉ bỏ `--dry-run` khi được giao quyền gộp. Script gộp `--no-ff`, chạy lần lượt `npm test` trong `core/` và `web/` trên cây gộp, rồi mới tạo commit và đẩy `main`. Khi xung đột, script giữ nguyên `main` và nhắn worker danh sách file. Nếu test lỗi, script huỷ gộp. Nếu đẩy lỗi, commit gộp còn ở máy, phiên và nhánh worker vẫn còn.
- Sau khi đẩy thành công, script nhắn “main đã đổi” cho các worker đang chạy cùng kho, đóng phiên kiểm và worker bằng `unlessChecking=1`, dọn worktree và xoá nhánh ở máy lẫn origin. Khi hộp thoại đang mở trong Terminal, chỉ hàng Terminal đang chạy nhận tin. Nếu không có `--evidence`, các cờ cũ `--check`, `--merge-into` và `--close` vẫn chỉ làm từng việc đã chọn.

## Quay lại trước một lượt (U)

Chạy `core/bin/undo.py <session> --list` để xem mốc của một phiên. Nếu thư mục của phiên nằm ngoài kho Git, script báo lỗi bằng tiếng Việt và thoát với mã khác 0. Thư mục mở lệnh có thể ở bất kỳ đâu. Dùng UUID thô của hộp thoại hoặc terminal. Thêm `--dry-run` thay cho `--list` để xem trước. Chạy `core/bin/undo.py <session>` để về mốc mới nhất hoặc thêm `--to N` để chọn mốc. Script dùng `BATON_API_URL`, mặc định `http://127.0.0.1:6856`.

| HTTP | Dữ liệu | Kết quả |
|---|---|---|
| `GET /api/session/<id>/undo` | Không cần body | `{sessionId, checkpoints:[{n,kind,at,head,branch,scope,oid,index}]}` theo số tăng dần. `at` tính bằng mili giây Unix. `kind` là `turn` hoặc `backup`. |
| `POST /api/session/<id>/undo` | `{"to":3,"dryRun":true}` hoặc `{}`. Cả hai trường đều tuỳ chọn. | `{ok,sessionId,to,dryRun,head,targetHead,files:[{status,path}],backup,message}`. Đường dẫn tính từ gốc Git. A là tạo lại, M là sửa, D là xoá, T là đổi loại. |

- Core chụp trước khi gửi lượt của hộp thoại, kể cả tin đợi trong hàng. Với terminal, core chụp khi chạy đề bài và khi Baton gửi lệnh. Gõ nháp chưa gửi không tạo mốc. Mỗi phiên giữ 20 mốc gần nhất trong `refs/baton/cp/<id>/<n>`, kể cả mốc dự phòng. Đóng phiên bằng DELETE sẽ xoá các mốc.
- Mốc lưu HEAD, phần đã stage và nội dung file trong thư mục phiên, kể cả file mới chưa theo dõi nếu Git không bỏ qua. Mốc dùng index tạm, không dùng stash. Phiên ngoài Git không có mốc. Các file sinh sau mốc trong phạm vi này sẽ bị xoá, kể cả file người khác vừa tạo. Nên dùng worktree riêng.
- `dryRun:true` giữ nguyên file, nhánh, index và danh sách mốc. Khi thực hiện, core chụp mốc dự phòng trước. Để làm lại, truyền số `backup` vừa nhận vào `--to`. Dòng “Huy đã quay lại trước lượt N, file đã về như cũ.” hiện trong nhật ký hộp thoại hoặc đầu ra terminal của Baton cho tới lệnh tiếp theo. Thao tác này không gọi mô hình và giữ nguyên lịch sử trò chuyện.
- Nếu phải lùi nhánh, core kiểm tra mọi commit sẽ bị bỏ qua các địa chỉ đọc và đẩy của từng remote đã cấu hình. Core có thể tải đối tượng Git còn thiếu để kiểm tra. Nếu có commit trên remote hoặc không kiểm tra được, core dừng trước khi đổi file.
- 400 khi tham số sai, 404 khi không có phiên, 409 khi không thể khôi phục an toàn. Ví dụ phiên đang chạy hoặc chờ duyệt, thiếu mốc, đã đổi nhánh, có xung đột với file bị bỏ qua, hoặc việc lùi nhánh ảnh hưởng đến file ngoài thư mục phiên. Với terminal, Baton xác định trạng thái từ màn hình CLI.

## Terminal cạnh hội thoại (C4)

Dùng UUID hộp thoại cho `chat` và UUID Terminal cho `terminal`. Mỗi lần mở lại sau khi đóng, Terminal có UUID mới. Mã hội thoại của CLI vẫn giữ nguyên.

1. Gọi `POST /api/chat/sessions/<dialogId>/terminal` với `{}`. Lấy `sessionId` trong phản hồi 200 làm `terminalId`. Mở hai lần khi Terminal còn chạy trả cùng ID và đưa phiên ra khỏi lưu trữ. Core giữ thư mục, tài khoản và quyền của hộp thoại. Claude dùng `--resume`, Codex dùng `resume`, Copilot dùng `--resume`, Antigravity dùng `--conversation`. Thiếu mã CLI, đang chạy lượt, chờ duyệt, còn tin trong hàng đợi hoặc còn lệnh nền thì trả 409. Core kiểm lại hạn mức trước khi mở.
2. Đọc `terminalId` ở danh sách và chi tiết hộp thoại, khung SSE `status` hoặc hàng `kind:"dialog"` của `/api/sessions/active?detail=1`. Khi trường này có giá trị, khoá ô nhập của hộp thoại. Core giữ `turnComplete:false` và trả 409 nếu gửi tin hoặc đóng hộp thoại. Nhắn qua `POST /api/terminal/<terminalId>/reply` với `{text}` hoặc `{key}`. Khi Codex đang hỏi cập nhật, gửi chữ kèm Enter trả 409 để tránh bấm nhầm.
3. Mở EventSource tại `GET /api/terminal/<terminalId>/stream?ansi=1&history=0`. Giữ hợp đồng cũ của sự kiện `screen` gồm `screen, state, attention, interactiveMenu, prompt, activity`. Thay cả màn sau mỗi khung. Core gửi màn đầu rồi cập nhật theo tín hiệu tmux control mode. `ansi=0` bỏ màu, `history` tối đa 5000 dòng. Ngắt EventSource chỉ dừng xem. Khi nhận `closed`, đóng EventSource. Khi mất mạng, nối lại để lấy màn hiện tại. Client cũ vẫn gọi được `GET /api/terminal/<terminalId>/screen`.
4. Gọi `DELETE /api/sessions/<terminalId>` khi muốn quay lại. Sau `closed:true` hoặc khi CLI tự thoát, đọc lại `GET /api/chat/sessions/<dialogId>` và nối lại `.../events?since=<seq cuối>`. Khi `terminalId:null`, gửi tiếp qua `.../messages`. Core nhập lời người dùng và câu trả lời từ phần bản ghi CLI viết thêm, đánh dấu `sourceTerminal`. Lượt chưa kết thúc được ghi nhận là gián đoạn. Nếu CLI không lưu bản ghi thì không có chữ để nhập. Copilot thiếu hỗ trợ tải lại phiên sẽ báo lỗi khi gửi tiếp.

### Mở từ Lịch sử

- Lấy `item.key` và `resumable` từ `GET /api/history/<key đã mã hoá>`. Khi `resumable:true`, gọi `POST /api/sessions` với `{kind:"terminal", historyKey:item.key}` và chữ ký như khi mở phiên. Không gửi thêm agent, tài khoản, thư mục, worktree hoặc đề bài. Lấy `sessionId` để mở luồng màn hình như bước 3.
- Core đối chiếu bản gốc, mã CLI, thư mục và tài khoản. Hỗ trợ bản gốc Claude, Codex và Copilot có UUID. Bản sao chỉ đọc và mục Antigravity thiếu ánh xạ không mở từ đây. Hộp thoại Antigravity dùng bước 1. Mã không còn dùng được hoặc đã có Terminal trả 409. Nếu 409 kèm `dialogId`, mở từ hộp thoại đó để giữ khoá.
- Bundle `216e1b7` chỉ mở Claude mới tại thư mục cũ. Để làm đúng hành vi đó, gọi `POST /api/sessions` với `{kind:"terminal", agent:"claude", cwd:item.cwd}`, bỏ `historyKey`. C4 dùng lại bộ đọc Antigravity của bundle.

## Mở phiên kiểm và nghiệm thu

- Với `POST /api/sessions` và `POST /api/chat/sessions`, gửi `"agent":"auto","role":"review"` và ID phiên worker trong `openedBy.sessionId`. Baton tra agent của phiên mẹ trong cả terminal và hộp thoại. Nếu người mở ở ngoài Baton, hãy ghi đúng tên agent trong `openedBy.agent`.
- Baton cũng nhận diện phiên kiểm từ `title` khi tiêu đề bắt đầu bằng “kiểm” (kể cả “kiểm chéo”), “review” hoặc “nghiệm thu”, hoặc các từ này đứng ngay sau dấu ` - ` (ví dụ `<Dự án> - Kiểm ...`, `<Dự án> - Nghiệm thu ...`, `<Dự án> - Review ...`), không phân biệt hoa thường. Không dò trong `prompt` để tránh chặn nhầm bản giao việc thường. Phiên khớp luôn được lưu với `role:"review"`, kể cả khi thiếu vai hoặc gửi vai khác. “Preview” không khớp.
- Bỏ trống `agent` hoặc dùng `"auto"` để chọn theo `roleOrder.review` và hạn mức. Thứ tự mặc định là Claude - Antigravity - Copilot. Cấu hình cũ có Codex cũng bị lọc. Baton loại cả agent của worker, kể cả khi đổi tài khoản.
- Chỉ định Codex hoặc cùng agent với phiên mẹ sẽ nhận HTTP 409 kèm gợi ý chọn agent khác. Nếu không ai đủ hạn mức, Baton trả 409 và không mở phiên. Khi tự nghiệm thu, Baton cũng loại hai lựa chọn này và báo lỗi nếu hết người kiểm.
- Phiên con vẫn cần `accept` hoặc `taskId`. Dùng `accept.review:false` khi có phiên kiểm riêng và khai đường dẫn file kết quả do người kiểm tạo sau khi mở phiên.

## Mở đầu não

Dùng `role:"head"` khi mở một phiên điều phối độc lập ở cấp cao nhất trong Baton, kể cả khi người mở đang ở ngoài Baton hoặc là một phiên trong Baton. Áp dụng cho `POST /api/sessions` và `POST /api/chat/sessions`. Ở `/api/sessions`, cả terminal và hộp thoại đều chọn theo thứ tự vai head nếu bỏ `agent`. API cũ `/api/chat/sessions` giữ cách chọn cũ. Chỉ đặt head cho đầu não độc lập, không đặt cho trưởng việc hay worker.

```bash
curl -sS -X POST http://127.0.0.1:6856/api/sessions \
  -H 'Content-Type: application/json' \
  -d '{"role":"head","cwd":"/home/dev/projects/baton_old","title":"Baton - Điều phối","openedBy":{"agent":"Claude","sessionId":"<id phiên mở>","name":"Claude - phiên \"desktop\""},"prompt":"Đọc HANDOFF.md và docs/DIEU-PHOI.md. Điều phối việc Huy đã giao."}'
```

- Phản hồi có `sessionId`, `level:1`. Core lưu `role:"head"` và giữ nguyên `openedBy` để truy vết; bảng ghi kiểu “Đầu não - do Claude mở”. Vai này chỉ đặt khi tạo phiên; `/api/sessions/sign` không đổi vai.
- Từ phiên đầu não mới, lấy `$BATON_SESSION_ID`, ký phiên con bằng ID này và bỏ `role:"head"`. Phiên con là cấp 2, lớp tiếp theo cấp 3; thêm lớp nữa trả 409. Đầu não mới không cần `accept` cho chính nó; phiên con phải có `accept` hoặc `taskId` trỏ tới việc có tiêu chí trong kế hoạch của đầu não.
- Kế hoạch `/api/plans/<id>`, nghiệm thu `/api/conductor/<id>` và hộp thư `/api/mailbox/<id>` dùng **ID đầu não mới**, không dùng ID người đã mở nó. Với hộp thoại, dùng UUID thô từ API, không thêm tiền tố UI `chat:`. Đầu não hộp thoại cũng nhận tin và kết quả nghiệm thu trong chính hộp thoại đó.
- Không có cờ head thì phân cấp theo chữ ký như cũ. Không giả `Origin`; chỉ Huy trên bảng đổi chữ ký đã có. Ký tạo vòng hoặc quá 3 cấp vẫn trả 409. Không tự nâng cấp hay mở lại phiên cũ.

## 0. Quy ước chung

### Ký hiệu cột "Dùng"

- `Lite`: component riêng của Lite gọi (Brainstorm, SPEC, bàn giao, quota).
- `Lưới`: lưới và ô terminal Vue gọi. Lite chạy trên lưới này.
- `-`: lưới và Lite không gọi.
- `Web`: lưới và Lite không gọi, bản thử trong `web/` gọi.

### Kết nối

- Server mặc định `127.0.0.1:34567` (`MULMOTERMINAL_HOST`, `PORT`). File: `server/config/env.ts`.
- Server không gửi header CORS cho API của Baton. Frontend chạy cổng khác phải proxy `/api`, `/ws`, `/auth`. Bật `ws: true` cho `/ws`.
- Proxy không được thêm header chuyển tiếp (`xfwd`). Có header đó thì bị 403 hoặc phải đăng nhập (mục 12).
- Chế độ dev: `GET` trang HTML ngoài `/api` bị chuyển sang cổng Vite cũ (`server/infra/http/dev-ui-redirect.ts`).

### Cổng chặn, theo thứ tự

1. Cổng xác thực (mục 12).
2. Host guard: header `Host` phải là loopback hoặc tên đã khai trong `MULMOTERMINAL_HOST` / `MULMOTERMINAL_ALLOWED_ORIGINS`. Sai: 403 dạng text. File: `server/infra/http/host-guard.ts`.
3. Same-origin: chỉ `POST`, `PUT`, `PATCH`, `DELETE`. `Origin` phải là loopback (mọi cổng) hoặc tên đã khai. Không có `Origin` thì chỉ cho gọi từ máy này. Sai: 403 `{error:"forbidden origin"}`. File: `server/routes/same-origin-guard.ts`.
4. WebSocket kiểm cùng luật `Origin`. Sai: socket bị hủy, không có phản hồi HTTP.

### Body, id, thư mục

- Body JSON cần `Content-Type: application/json`, tối đa 25 MB.
- JSON hỏng và đường dẫn `/api` không tồn tại trả HTML, không phải JSON.
- Id phiên là UUID.
- `?cwd=` là đường dẫn tuyệt đối (`~` được mở rộng). Nhiều route trả 400 (đường dẫn sai dạng) hoặc 404 (không có thư mục), body `{error, cwd}`. Bỏ trống: thư mục mặc định (`CLAUDE_CWD`, mặc định `~/mulmoclaude`). Route theo phiên thì lấy thư mục của phiên. File: `server/routes/routeParams.ts`, `server/config/workspace.ts`.

## 1. Terminal WebSocket

File: `server/routes/ws-routes.ts`, `server/routes/terminal-ws-path.ts`, `server/routes/ws-accept.ts`, `server/session/pty/pty-connection.ts`, `server/session/ws-frames.ts`. Đường dẫn phải khớp chính xác.

### 1.1 Endpoint

| Đường dẫn | Việc | Query riêng | Dùng |
|---|---|---|---|
| `/ws` | Claude | `gui`, `provider`, `model`, `customAgent`, `account` | Lưới |
| `/ws/codex` | Codex | `gui`, `account` | Lưới |
| `/ws/antigravity` | Antigravity (`agy`) | `gui` | Lưới |
| `/ws/copilot` | Copilot | `gui` | Lưới |
| `/ws/launch` | Shell hoặc lệnh đã cấu hình, nối lại được | `shell=1` hoặc `launcher=<chỉ số>` | Lưới |
| `/ws/run` | Lệnh chạy một lần | `index=<n>`, hoặc `buttonId` + `session`, `agent`, `model` | Lưới |

Còn `/ws/grok`, `/ws/muse`, `/ws/cursor`. Baton chưa dùng.

### 1.2 Query chung

| Tham số | Ý nghĩa |
|---|---|
| `session` | UUID để nối lại hoặc chạy tiếp. Bỏ trống: phiên mới. Sai dạng: bị bỏ qua. |
| `cwd` | Thư mục chạy. **Luôn gửi**, cả khi nối lại. |
| `cols`, `rows` | Cỡ ban đầu. Hợp lệ: cols 2–500, rows 1–200. |
| `gui=0` | Ô terminal thường. Baton nên luôn gửi. |
| `unplaced=1` | `[chưa commit]` Phiên mới được giữ lại và vào danh sách chờ nhận. WebSocket không có `Origin` cũng được tính như vậy. Không áp cho `/ws/run`. |

Vì sao nên gửi `gui=0`:

- Thiếu nó, Claude, Codex, Copilot được gắn toàn bộ GUI MCP của chế độ xem đơn.
- Thiếu nó, ô Claude, Copilot, Antigravity bị coi là đang được xem (`active`), nên không bật cờ chờ (`waiting`).
- Thiếu nó, thư mục của phiên không được ghi lại (trừ phiên mở kiểu `unplaced`). Sau khi server khởi động lại, `cwd` có thể là `null`.

Vì sao phải gửi `cwd`:

- Claude tìm transcript theo `cwd`. Thiếu thì có thể sinh phiên mới.
- Codex và Antigravity chạy tiếp ở thư mục mặc định nếu PTY và tmux đã mất.
- Copilot nhớ thư mục cũ, ưu tiên hơn `cwd` gửi lên.

### 1.3 Quy tắc cấp id

Server giữ id đã xin khi còn PTY, còn tmux, hoặc chạy tiếp được. Ngược lại cấp id mới. Client phải lưu id trong frame `session`.

| Agent | Chạy tiếp từ đĩa khi |
|---|---|
| Claude | Có transcript của id trong `cwd` |
| Codex | Có rollout đã ánh xạ với id |
| Antigravity | Có conversation đã ánh xạ với id |
| Copilot | Có phiên của id trong thư mục |

Luật khác: mỗi git worktree chỉ một phiên agent mới (`/ws/launch` được miễn). Một id đang chạy agent này không mở được qua endpoint agent khác.

### 1.4 Frame

Mọi frame là JSON dạng text.

Server gửi:

| `type` | Trường | Client làm gì |
|---|---|---|
| `session` | `id`, `cwd` | Frame đầu khi được nhận. Lưu lại. |
| `output` | `data` | Ghi vào xterm. |
| `exit` | `exitCode`, `signal`, `lifetimeMs`, `reattached`, `ended`, `exitUnrecorded`, `closedOnRequest` | Không tự nối lại. `ended:true` là phiên đã hết. `ended:false` là chỉ client mất, phiên có thể còn. |
| `error` | `message` | Hiện lỗi. Không nối lại. |
| `superseded` | - | Cửa sổ khác đã nhận phiên. Không nối lại. |
| `paneMode` | `inCopyMode` | Báo tmux đang ở copy-mode, gõ không ăn. |
| `credential` | `id`, `label`, `detail` | Chỉ khi bật xoay token. |
| `heat` | `level`, `finale` | Hiệu ứng. Bỏ qua được. |

Client gửi:

| `type` | Trường | Tác dụng |
|---|---|---|
| `input` | `data` | Byte gõ vào PTY, gồm cả trả lời tự động của xterm. |
| `resize` | `cols`, `rows` | Đổi cỡ. Gửi ngay khi socket mở và mỗi lần ô đổi cỡ. |
| `view` | `active` | Ô được nhìn hoặc rời mắt. `true` xóa cờ chờ. Gửi `false` khi rời ô. |
| `attention` | `waiting` | Đánh dấu chưa đọc hoặc đã đọc. |
| `terminate` | - | Đóng phiên ngay. |
| `exitCopyMode` | - | Thoát copy-mode. |
| `redraw` | - | Nhờ tmux vẽ lại, tối đa 8 lần mỗi socket. |

`/ws/run` chỉ nhận `input` và `resize`. Đóng socket là giết lệnh.

Frame gửi sớm (trước khi PTY sẵn sàng) được giữ và phát lại theo thứ tự.

### 1.5 Nối lại, cỡ, dọn phiên

- Nối lại: mở đúng endpoint với `session` cũ. Reset xterm trước. Server gửi một frame `output` chứa đuôi bộ đệm (tối đa 1 MiB), sau đó tmux vẽ lại khi nhận `resize`.
- Socket cũ của cùng phiên nhận `superseded` rồi bị đóng.
- Giao diện Vue tự nối lại với độ trễ 500 ms, gấp đôi dần, tối đa 5 s (`src/composables/reconnectPolicy.ts`).
- Khi socket đóng (`server/session/lifecycle.ts`):
  - đang làm (`working`): giữ;
  - đang chờ (`waiting`): dọn sau 30 phút (`WAIT_REAP_GRACE_MS`, `0` là không dọn);
  - rảnh: dọn sau 30 giây.
- Dọn là giết cả phiên tmux. Agent không báo trạng thái sẽ bị coi là rảnh.
- `[chưa commit]` Phiên mở bằng API (mục 4.1) hoặc kiểu `unplaced` không bị dọn cho tới khi có client gắn bằng `session=<id>`, hoặc bị đóng. Sau đó áp luật trên.
- Server khởi động lại: tmux còn sống, nối lại bằng id cũ.

## 2. Kênh pub/sub `/ws/pubsub`

File: `server/infra/async/pubsub.ts`. Client Vue: `src/composables/usePubSub.ts`. Dùng: Lưới.

- Giao thức socket.io, `path: "/ws/pubsub"`, chỉ transport `websocket`.
- Client phát `subscribe` hoặc `unsubscribe` kèm tên kênh.
- Server phát sự kiện `data`: `{channel, data}`.
- Không phát lại sự kiện cũ. Mỗi lần nối lại: đăng ký lại và đọc lại bằng HTTP.

| Kênh | `data` | Định nghĩa |
|---|---|---|
| `sessions` | Xem dưới | `server/session/lifecycle.ts` |
| `prompt-submitted` | `{sessionId}` | `common/promptChannel.ts` |
| `pty-opened` | `{sessionId, cwd}` | `common/ptyOpenedChannel.ts` |
| `ask-question` | `{sessionId, toolUseId, questions}` hoặc `{sessionId, toolUseId, done:true}`. Chỉ khi bật `questionPaneEnabled`. | `common/askQuestion.ts` |
| `dir-config` | `{cwd}` | `server/routes/app-routes.ts` |
| `file-write` | `{file}` | `common/fileWriteChannel.ts` |

Ba dạng tin trên `sessions`:

- Dòng trạng thái: `{id, cwd, working, waiting, event, lastPrompt, aiTitle, lastResponse, memo}`.
- Phiên mới: `{id, working:false, event:"created"}`.
- Phiên bị dọn: `{id, working:false, event:"closed", failed}`.

Dòng này không có `agent`.

Đọc trạng thái:

| Điều kiện | Nghĩa |
|---|---|
| `working` | Đang làm |
| `waiting` và `event:"Notification"` | Cần người dùng |
| `waiting` và `event:"Stop"` | Xong, chưa xem |
| `event:"MarkedUnread"` | Người dùng đánh dấu chưa đọc |
| Còn lại | Rảnh |

Nguồn trạng thái theo agent:

| Agent | Nguồn | Hạn chế |
|---|---|---|
| Claude | Hook cấp riêng mỗi phiên | - |
| Codex | Đọc rollout, thêm hook hỏi quyền | - |
| Antigravity | Hook `PreInvocation`, `Stop` | Không báo hộp hỏi quyền |
| Copilot | File hook chung toàn máy | Mất trạng thái nếu file do người dùng viết hoặc bản server khác chiếm |

## 3. Danh sách phiên và trạng thái

File chính: `server/routes/session-routes.ts`.

| Method, path | Request | Response | Lỗi | File | Dùng |
|---|---|---|---|---|---|
| `GET /api/sessions` | `cwd?` | `{cwd, sessions:[{id, title, mtime, working, waiting, event, hidden, failed, account?, attached, runningKey}]}` | 400/404 cwd; 500 `{error}` | `session-routes.ts` | Lưới |
| `GET /api/codex/sessions` | `cwd?` | `{cwd, sessions:[{id, title, mtime, account?, attached, runningKey}]}` | như trên | `session-routes.ts` | Lưới |
| `GET /api/antigravity/sessions` | `cwd?` | `{cwd, sessions:[{id, title, mtime, attached, runningKey}]}` | như trên | `session-routes.ts` | Lưới |
| `GET /api/copilot/sessions` | `cwd?` | như Antigravity | như trên | `session-routes.ts` | Lưới |
| `GET /api/sessions/active` `[chưa commit]` | - | `{sessions:[{id, agent, cwd, title, state, onScreen, unplaced, idleSeconds}]}`; `state`: `working`, `waiting`, `idle` | 403, 500 | `server/routes/api-sessions-routes.ts` | Web |
| `GET /api/sessions/unplaced` | - | `{sessions:[{id, agent, cwd}]}`; `cwd` có thể `null` | - | `session-routes.ts` | Lưới |
| `GET /api/sessions/live` | `ids=a,b` (tối đa 200) | `{asked:[], live:[]}`. `asked` rỗng nghĩa là không kiểm được. | - | `session-routes.ts`, `session/list/live-sessions.ts` | - |
| `GET /api/activity` | `ids=a,b` (tối đa 200) | `{<id>:{working, waiting, event}}`. Id lạ trả toàn `false`. | - | `session-routes.ts` | Lưới |
| `GET /api/session/:id` | `cwd?`, `agent?` (mặc định claude) | `{id, cwd, working, waiting, event, lastPrompt, lastResponse, aiTitle, customTitle, memo, agentTitle?, agentTitleKind?, collection, peerName, usage:{inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens}, context:{model, contextTokens, ...}, workPhase}` | 400, 404 | `session-routes.ts` | Lưới |
| `POST /api/session/:id/memo` | `{text}`; rỗng là xóa; tối đa 200 ký tự | `{id, memo}` | 400, 500 | `session-routes.ts` | Lưới |
| `GET /api/tmux/sessions` | - | `{sessions:[{key, cwd, agent, idleSeconds, attached, resumable, reapable}], armedReapIntervalHours}` | 403 | `server/infra/process/tmux-routes.ts` | Lưới |
| `GET /api/grid-layout` | - | `{layout, attached:[id]}` | 403 | `server/routes/grid-layout-routes.ts` | Lưới |
| `POST /api/grid-layout` | `{layout:object}` | `{ok:true}` | 400, 413, 500 | `server/routes/grid-layout-routes.ts` | Lưới |

Ghi chú:

- `GET /api/sessions` không có `cwd`: đọc thư mục mặc định, ẩn các phiên mở bằng `gui=0`. Tối đa 50 phiên và 10 phiên nền.
- `GET /api/session/:id` có tác dụng phụ: có thể sinh tiêu đề AI cho phiên Claude. Đừng gọi dày.
- `layout` giao diện Vue lưu: `{cells:[{uid, session, cwd, agent?, launcher?, ...}], expanded, page, nextUid, sortMode}`. Bản ghi sau thắng. Frontend mới ghi vào đây sẽ đè bố cục của Vue.
- Nên dùng `sessions/active` làm danh sách chính, cùng kênh `sessions` để cập nhật. `agent` và `cwd` có thể `null`.
- `sessions/active` gộp PTY đang chạy, tmux còn sống và danh sách chờ nhận. Phiên chỉ còn trong tmux hoặc danh sách chờ luôn báo `idle`, dù `activity` có thể khác. Phiên chờ nhận đã chết vẫn có thể hiện.

## 4. Mở và đóng ô

### 4.1 Mở

Hai cách: mở WebSocket ở mục 1 không kèm `session`, hoặc gọi `POST /api/sessions` rồi gắn sau.

| Method, path | Request | Response | Lỗi | File | Dùng |
|---|---|---|---|---|---|
| `POST /api/sessions` `[chưa commit]` | `{agent?, cwd?, prompt?, run?}`; `agent` mặc định `claude`; `prompt` tối đa 20 000 ký tự; `run` mặc định `true` | 201 `{ok:true, sessionId, agent, cwd, seedRuns}` | 400, 403, 413, 500 `{error}` | `server/routes/api-sessions-routes.ts` | Web |
| `POST /api/plugin/spawnBackgroundChat` | `{message, agent?, draft?, hidden?, project?, collection?, guiGroups?, tier?, taskKind?}` | `{message, jsonData:{chatId, agent}}` | Lỗi vẫn là 200, chỉ có `message`, không có `jsonData` | `server/routes/plugin-routes.ts` | Lưới |
| `GET /api/collection-projects` | - | `{projects:[{id, label, cwd}]}` | - | `server/routes/app-routes.ts` | - |

Ghi chú `POST /api/sessions`:

- `cwd` là thư mục bất kỳ đang có. Bỏ trống: thư mục mặc định.
- Gắn sau bằng `/ws/<agent>?session=<sessionId>&cwd=...&gui=0`.
- `run:false` chỉ giữ nháp với Claude. Agent khác vẫn chạy `prompt`. Đọc `seedRuns` để biết.
- Không áp chính sách Baton, không chọn được model, không kiểm luật một phiên mỗi worktree.

Ghi chú `spawnBackgroundChat`:

- Mở phiên không cần WebSocket. Sau đó gắn bằng `/ws/<agent>?session=<chatId>&cwd=...&gui=0`.
- Không nhận `cwd`. Chỉ nhận `project` là id trong `collection-projects` (thư mục mặc định và `cwdPresets`). Id lạ bị từ chối.
- `agent` lạ thành `claude`.
- `draft` chỉ có tác dụng với Claude. Agent khác chạy `message` ngay.
- `hidden:false` thì phiên vào `sessions/unplaced`.
- `guiGroups` chỉ cho claude, codex, copilot.
- Chính sách Baton chỉ áp khi có header `x-mulmoterminal-session` (agent gọi). Trình duyệt không gửi header này, nên `tier`, `taskKind` không có tác dụng và không chọn được model.

### 4.2 Đóng

| Method, path | Request | Response | Lỗi | File | Dùng |
|---|---|---|---|---|---|
| `POST /api/session/:id/terminate` | - | `{ok:true, ended}`. Ô đang gắn không bị yêu cầu đóng. | 400, 403 | `server/infra/process/tmux-routes.ts` | Lưới |
| `POST /api/session/:id/close` | - | `{ok:true, ended}`. Ô đang gắn nhận `closedOnRequest`. | 400, 403 | `server/infra/process/tmux-routes.ts` | - |
| `POST /api/tmux/cleanup-orphans` | - | `{killed, killedCount}` | 403 | `server/infra/process/tmux-routes.ts` | - |
| `POST /api/shutdown` | - | `{stopping:true}`, rồi server tắt | 403 | `server/routes/shutdown-routes.ts` | Lưới |

`ended:false` nghĩa là tmux vẫn còn. Đừng coi là đã đóng.

### 4.3 Thả file vào phiên

| Method, path | Request | Response | Lỗi | File | Dùng |
|---|---|---|---|---|---|
| `POST /api/session/:id/drop` | Body là byte thô. `Content-Type` của file. Header `x-drop-filename` (percent-encoded). Tối đa 110 MiB. | `{path}` | 400; 404 phiên không có PTY; 413; 500 | `server/routes/drop-routes.ts` | Lưới |

### 4.4 Chọn thư mục và cấu hình

| Method, path | Request | Response | Lỗi | File | Dùng |
|---|---|---|---|---|---|
| `GET /api/config` | - | Toàn bộ config công khai, thêm `cwd`, `home`, `worktreesRoot`, `storiesRoots`, `terminalUnicodeVersion`, `terminalWidthTable` | - | `server/config/config-routes.ts` | Lưới |
| `POST /api/config` | Một phần config | Config mới | 400, 409, 500, 503 | `server/config/config-routes.ts` | Lưới |
| `POST /api/config/cwd-presets/record` | `{path, label?}` | `{cwdPresets}` | 400, 409, 500, 503 | `server/config/config-routes.ts` | Lưới |
| `POST /api/config/cwd-presets/remove` | `{path}` | `{cwdPresets}` | như trên | `server/config/config-routes.ts` | Lưới |
| `POST /api/config/cwd-presets/prune-missing` | - | `{cwdPresets, unreachable}` | 409, 500, 503 | `server/config/config-routes.ts` | Lưới |
| `GET /api/dir-suggest` | `path` | `{exists, suggestions}` | 400 | `server/files/dir-suggest-route.ts` | Lưới |
| `POST /api/pick-file` | `{directory?}` | `{paths}` (hộp thoại của hệ điều hành) | 403; 409 đang mở; 500 | `server/files/pick-file.ts` | Lưới |

- Trường hay cần trong config: `cwd`, `home`, `cwdPresets`, `defaultAgent`, `launchers`, `terminalSubmit`, `questionPaneEnabled`, `usageGauge`, `sessionIdleReapDays`.
- Thêm thư mục: dùng `cwd-presets/record`. Đừng gửi cả mảng `cwdPresets` qua `POST /api/config`, dễ xóa mất mục của cửa sổ khác.

### 4.5 Worktree

| Method, path | Request | Response | Lỗi | File | Dùng |
|---|---|---|---|---|---|
| `GET /api/worktrees` | `cwd` | `{isGit, base, worktrees:[{path, branch, head, task, dirty, session}]}` | - | `server/git/worktree-routes.ts` | Lưới |
| `POST /api/worktrees/create` | `{repoDir, task, issue?}` | `{path, branch}` | 400, 403, 500 | `server/git/worktree-routes.ts` | Lưới |
| `POST /api/worktrees/remove` | `{repoDir, path, deleteBranch?, force?}` | `{ok:true}` | 400, 403; 409 `{ok:false, reason:"not-managed"\|"dirty"}`; 500 | `server/git/worktree-routes.ts` | Lưới |

## 5. Agent và khả dụng

| Method, path | Request | Response | Lỗi | File | Dùng |
|---|---|---|---|---|---|
| `GET /api/agents/availability` | - | `{agents:[{agent, available:true} \| {agent, available:false, reason, installGuide}]}` | - | `server/routes/agent-availability-routes.ts` | Lưới |
| `GET /api/launch-options` | - | `{providers:[{id, label, ready, reason?, tokenEnv, models}], anyReady}` | - | `server/config/config-routes.ts` | Lưới |
| `GET /api/gui-mcp-groups` | `cwd` | `{groups}`; thư mục sai trả rỗng | - | `server/routes/gui-mcp-routes.ts` | Lưới |
| `POST /api/gui-mcp-groups` | `{cwd, group, enabled:boolean}` | Kết quả có `ok` | 400 `{ok:false, message}` | `server/routes/gui-mcp-routes.ts` | Lưới |

- `reason`: `missing`, `no-such-path`, `not-executable`.
- Danh sách khả dụng chụp lúc server khởi động. Cài thêm CLI thì phải khởi động lại. `PATH` của server phải thấy CLI (`~/.local/bin` cho `agy`).
- Bật nhóm MCP chỉ có tác dụng ở lần khởi động ô sau.

## 6. Quota

| Method, path | Request | Response | Lỗi | File | Dùng |
|---|---|---|---|---|---|
| `GET /api/rate-limits` | - | `{claude, codex, probing, claudeProbe, claudeProbeStall?, claudeProbeCwd, accounts?}` | - | `server/agents/rate-limit/rate-limit-routes.ts` | Web |
| `POST /api/rate-limits/refresh` | - | như trên; đồng thời đọc lại Codex và có thể chạy probe Claude | 403 | `server/agents/rate-limit/rate-limit-routes.ts` | Lite, Lưới |
| `GET /api/baton/status` | - | `{order, agents:[{agent, usedPercent, source, verdict}], secretary}` | - | `server/routes/baton-routes.ts` | Web |
| `PUT /api/baton/usage` | `{agent, percent}`; `percent` 0–100 hoặc `null` | Một phần tử `{agent, usedPercent, source, verdict}` | 400 `{error}`; 403 | `server/routes/baton-routes.ts` | Web |

Kiểu dữ liệu:

- `claude`, `codex`: `{fiveHour:{usedPercentage, resetsAt_sec}\|null, sevenDay:...}` hoặc `null`. `null` nghĩa là không có số, không phải 0%.
- `claudeProbe`: `ok`, `no-claude`, `no-windows`, `no-report`.
- `agent`: `claude`, `antigravity`, `codex`, `copilot`.
- `source`: `measured`, `manual`, `none`.
- `verdict`: `{ok:true}` hoặc `{ok:false, reason}`. Đây là việc agent đó có được nhận việc do agent khác giao.

Cách dùng:

- Số đo Claude chỉ mới khi có người gọi `refresh`. Giao diện Vue gọi mỗi 120 s, hoặc 6 s khi `probing`. Probe Claude tốn một ít quota. Tắt `usageGauge` thì không đo.
- `/api/rate-limits` bỏ số Claude cũ hơn 60 phút. `/api/baton/status` giữ tới 6 giờ. Hai nơi có thể lệch.
- `status` lấy cửa sổ cao hơn trong 5h và 7d. Không có giờ đo, giờ reset, ngưỡng, Standby. Cần giờ reset thì đọc `/api/rate-limits`.
- Số đo thắng số nhập tay.
- Antigravity và Copilot không có số đo.

Chính sách: `~/.mulmoterminal/baton-policy.json` (`common/batonPolicy.ts`, `server/baton/policy-store.ts`).

- Chung: `order`, `maxChildren` 2, `maxMessagesPerHour` 6, `maxDelegationWords` 300, `duplicateWindowMinutes` 5, `approvalTiers` `["heavy"]`, `secretary.{enabled, model}`.
- Mỗi agent: `threshold`, `standby`, `manualPercent`, `expires`, `allowUnknown`, `requireApproval`, `mayReadScreens`, `models.{light, medium, heavy}`.
- API chỉ ghi được `manualPercent`.
- Lite cũ lưu ngưỡng, Standby, số nhập tay trong `localStorage`, không đồng bộ với file này.

### Số đo cũ và kế hoạch đầu não (4-12)
- `GET /api/baton/status`: mỗi login Claude/Codex có thêm `lastReading {reportedAt_ms, fiveHour, sevenDay}` (số đo cuối, dù cũ; mỗi cửa sổ `{usedPercentage, resetsAt_sec}`). `fiveHour`/`sevenDay` phẳng vẫn chỉ có khi số còn mới.
- `GET /api/conductor` → `{boards:[{head, state: working|ready|accepted|returned, items, report}]}`. `POST /api/conductor/:head/decision {accept, note?}` chỉ từ trình duyệt (không có Origin thì 403). `POST /api/sessions` do phiên trong Baton mở cần `accept` hoặc `taskId` (409 nếu thiếu, 400 nếu lệnh kiểm không được phép). Khuôn: `docs/DIEU-PHOI.md`.
- `GET /api/plans` → `{plans: [{id, plan} | {id, error}]}`; `PUT /api/plans/:id` ghi một kế hoạch (400 sai khuôn, 413 quá 64 KB). Khuôn: `docs/DIEU-PHOI.md`.

### Tự chọn agent và phiên đã thoát (5-12, core)
- `POST /api/sessions`, `/api/jobs`, `/api/mac/jobs`: bỏ `agent` hoặc gửi `agent:"auto"` thì core tự chọn theo `role` (`worker` mặc định, `hard`, `review`, `head`). Thứ tự mặc định: worker antigravity→codex→claude→copilot; hard claude→antigravity→codex→copilot, review claude→antigravity→copilot; head copilot→antigravity→claude→codex (Agy đang Standby thì bị bỏ qua); đổi bằng `roleOrder` trong file chính sách. Ưu tiên agent có số quota (đo hoặc nhập tay); quota không rõ/cũ không tính là 0%. Phản hồi và meta phiên có `autoPick {role, agent, key, reason, considered:[{agent, key, ok, quota: known|unknown, usedPercent, source, reportedAt_ms, threshold, code?, reason}]}`; không ai dùng được → 409 `{blocked, autoPick}`; `role` sai → 400. Chỉ định `agent` vẫn phải tuân thủ quy tắc [mở phiên kiểm](#mở-phiên-kiểm-và-nghiệm-thu). Trước đây bỏ `agent` nghĩa là claude (`/api/sessions`) hoặc antigravity (`/api/jobs`).
- Agent thoát: core gắn hook tmux `pane-died` (kèm `remain-on-exit`) cho phiên nó mở hoặc thấy đang chạy; hook lưu màn cuối (2000 dòng, thường + ANSI) vào `BATON_HOME/ended/<id>.{screen,ansi}`, rồi `<id>.json {at_ms, exitStatus, height}`, rồi đóng tmux. `/api/sessions/active` giữ hàng `live:false`, `ended {at_ms, cause: agent-exited|tmux-gone|closed, exitStatus?, by?, detectedAt_ms}`, `tail` lấy từ màn đã lưu. Bản ghi không bao giờ bị xoá; bản ghi cũ chưa từng thấy chạy, không có màn lưu (`tmux-gone`) vào lưu trữ. Khi bật `autoArchiveIdleMinutes`, Baton chỉ tự lưu phiên có `meta.level >= 2` và `role` khác `head` sau khi đứng yên hoặc đã thoát đủ thời gian cấu hình (tối thiểu 90 phút, kể cả với cấu hình cũ 30 hoặc 60 phút). `GET /api/terminal/:id/screen` (`ansi`, `history` như phiên sống) trả `{screen, saved, live:false, ended}`; không có màn lưu thì `saved:false`, `screen:""`; id lạ vẫn 404.
- Lệnh chạy nền (5-12): hộp thoại Claude có `background` (số lệnh nền) ở `/api/chat/sessions` và khung SSE `status`; Claude tự thức dậy thì `state` về `working`. Phiên terminal có `activity.kind:"background"`; không bị tự lưu trữ, dọn hay đóng hàng loạt, nhạc trưởng chưa chấm.
- `DELETE /api/sessions/:id` không xoá bản ghi: lưu màn cuối, đóng tmux, ghi `ended {cause:"closed", by: "Huy"|"api"}` (phiên đã thoát giữ `at_ms`, `exitStatus`), cất khỏi bảng.

## 7. Thư ký

| Method, path | Request | Response | Lỗi | File | Dùng |
|---|---|---|---|---|---|
| `POST /api/baton/secretary/classify` | `{message}` | `{tier, kind, source}` | 400 `{error:"message is required"}`; 403 | `server/routes/baton-routes.ts`, `server/baton/secretary.ts` | - |

- `tier`: `light`, `medium`, `heavy`. `kind`: `read`, `write`. `source`: `secretary` hoặc `rules`.
- Nội dung được che key, token rồi gửi sang Groq. Chỉ 12 000 ký tự cuối.
- Groq lỗi thì dùng luật từ khóa, vẫn trả 200.
- Mỗi lần một request, cách 1,2 s, hết giờ sau 15 s. Đặt timeout phía client trên 20 s.
- Route chỉ phân loại, không chọn agent, không mở phiên.

## 8. Đọc màn hình, trả lời, câu hỏi

| Method, path | Request | Response | Lỗi | File | Dùng |
|---|---|---|---|---|---|
| `GET /api/terminal/:id/screen` | - | `{screen}`: text thuần, tối đa 300 dòng, 256 KiB | 400; 404; 500 | `server/routes/terminal-reply-routes.ts` | Lite |
| `POST /api/terminal/:id/reply` | `{text}` hoặc `{key}` hoặc `{keys:[]}` | `{ok:true}` | 400; 403; 409; 413 | `server/routes/terminal-reply-routes.ts`, `server/routes/terminalReply.ts` | Lite |
| `GET /api/question/:id` | - | `{question}`: `{sessionId, toolUseId, questions:[{question, header, options:[{label, description?}], multiSelect}]}` hoặc `null` | 400 | `server/routes/tool-routes.ts` | Lưới |
| `POST /api/question/:id/answer` | `{toolUseId, picks?:number[][], text?}` | `{ok:true}` | 400; 409 `{ok:false, reason}` | `server/routes/tool-routes.ts` | Lưới |
| `GET /api/tool-calls/:id` | - | `{sessionId, toolCalls}` | 400 | `server/routes/tool-routes.ts` | Lưới |

Chi tiết `reply`:

- Ưu tiên: `key`, rồi `keys`, rồi `text`.
- `text`: tối đa 4000 ký tự. Xuống dòng và ký tự điều khiển thành dấu cách. Dán vào ô nhập, 150 ms sau nhấn Enter. Không xóa chữ đang gõ dở.
- Phím: `Enter` (`Return`, `CR`), `Escape` (`Esc`), `Up`, `Down`, `Left`, `Right` (hoặc `ArrowUp`...), `Tab`, `Space`, `Ctrl+C` (`Ctrl-C`). Không phân biệt hoa thường. Tối đa 16 phím.
- 400: id sai, thiếu nội dung, phím lạ, mảng rỗng, quá 16 phím, chữ không có gì để gõ.
- 409 `reason:"question-open"`: đang mở hộp `AskUserQuestion`. Hãy dùng `answer`.
- 409 khác: phiên không có PTY trong tiến trình này (ví dụ sau khi server khởi động lại mà chưa gắn lại).
- Chỉ chặn hộp `AskUserQuestion`. **Hộp hỏi quyền không bị chặn**: Enter có thể phê duyệt lệnh.

`answer`: `picks[i]` là chỉ số lựa chọn của câu `i`, tăng dần. `text` chỉ dùng cho một câu chọn một. `reason`: `closed`, `bad-picks`, `unwritable`, `partial`. Cần bật `questionPaneEnabled`; tắt thì `question` luôn `null` và `answer` trả 409 `closed`. Mặc định tắt, server thật cũng đang tắt. Frontend muốn trả lời câu hỏi phải bật qua `POST /api/config`, hoặc gõ qua frame `input`.

## 9. SPEC.md và bàn giao (Lite)

File: `server/routes/cockpit-spec-routes.ts`.

| Method, path | Request | Response | Lỗi | Dùng |
|---|---|---|---|---|
| `GET /api/cockpit/spec` | `cwd?` | `{cwd, path, content, diff, truncated}` | 400 | Lite |
| `POST /api/cockpit/spec/save` | `{cwd?, content}`; tối đa 500 000 ký tự | `{ok:true, path}` | 400, 403, 413, 500 | Lite |
| `POST /api/cockpit/spec/append` | `{cwd?, text}`; tối đa 20 000 ký tự | `{ok:true, path}` | 400, 403, 413, 500 | Lite |

- Chỉ đụng file `SPEC.md` ngay trong `cwd`. Chưa có file thì `content` rỗng.
- `diff` là `git diff HEAD`, tối đa 200 000 ký tự. Không có file chưa track. `truncated` chỉ nói về `diff`. `content` bị cắt ở 1 000 000 ký tự.
- `save` ghi đè, không kiểm phiên bản. Agent sửa cùng lúc sẽ mất phần sửa.
- Không có route bàn giao riêng. Lite tự làm: đọc `/api/session/:id`, dự phòng bằng `/screen`, cho người dùng sửa, rồi `append`. Xem `src/components/CockpitLiteStage.vue`.
- Brainstorm: `reply` (nháp) → `screen` → `reply` (phản biện) → `screen` → `append`. Khung prompt ở `common/cockpitLite.ts`.

## 10. Hội thoại

File: `server/routes/session-routes.ts`. Mọi route cần `session`; `cwd?` tùy chọn.

| Method, path | Request thêm | Response | Lỗi | Dùng |
|---|---|---|---|---|
| `GET /api/transcript/view` | `before?` (con trỏ) | `{view:{status, turns?, truncated?}, older}` | 400 | Lưới |
| `GET /api/transcript/prompts` | `agent?` | `{prompts, truncated}`; chỉ Claude, Codex | 400 | Lưới |
| `GET /api/transcript/timeline` | - | `{events:[{ts, tool, summary}], truncated}`; chỉ Claude | 400 | Lưới |
| `GET /api/transcript/last-turn` | `agent?`, `as=reply?` | `{prompt, reply, text}` | 400 | Lưới |
| `GET /api/transcript/relay` | `agent?`, `dest` | `{status, text, mark, count}` | 400 | Lưới |
| `POST /api/transcript/relay-mark` | query như trên, body `{mark}` | `{ok:true}`; không có hội thoại thì `{status:"no-turn", ...}` | 400, 403, 500 | Lưới |

`view.status`: `ok`, `none`, `cleared`, `too-large`, `not-supported`. Dòng trong `turns[].rows` có `kind`: `user`, `assistant`, `tool`, `unknown`. Dùng lại `older` để lấy trang cũ hơn.

## 11. File và diff

Lite cũ xem diff ở panel SPEC (mục 9). Ô terminal có diff worktree và khung file.

| Method, path | Request | Response | Lỗi | File | Dùng |
|---|---|---|---|---|---|
| `GET /api/worktrees/diff` | `cwd` | `{isWorktree, base, ahead, dirty, files:[{path, additions, deletions, status}], patch, truncated}`. Chỉ cho worktree do app quản. | - | `server/git/worktree-routes.ts` | Lưới |
| `GET /api/git-status` | `cwd?`, `fresh=1?` | `{repo, branch, detached, dirty, ahead, behind, upstream}` | 400, 404 | `server/routes/dir-routes.ts` | Lưới |
| `GET /api/files/browse/list` | `cwd?`, `path?` | `{cwd, path, entries:[{name, dir, size}]}` | 400, 403, 404 | `server/files/files-browse.ts` | Lưới |
| `GET /api/files/browse/text` | `cwd?`, `path` | `{text, version}`. Mỗi lần đọc lưu một bản backup. | 400, 403, 404, 413, 415 | `server/files/files-browse.ts` | Lưới |
| `GET /api/files/browse/version` | `cwd?`, `path` | `{version}` | 403, 404, 413, 500 | `server/files/files-browse.ts` | Lưới |
| `PUT /api/files/browse/write` | query `cwd?`, `path`; body `{text, baseVersion:string\|null}` | `{ok:true, version, dirConfig?}` | 400; 403; 404; 409 `{error, version}`; 413; 415; 500 | `server/files/files-browse.ts` | Lưới |
| `GET /api/files/browse/git-status` | `cwd?` | `{repo, files, truncated?}` | - | `server/files/files-git-status.ts` | Lưới |
| `GET /api/files/raw` | `path`, `cwd?` hoặc `project?` | Byte của file. `cwd` chỉ nhận thư mục mặc định hoặc thư mục của phiên đang chạy. | 400, 403, 404 | `server/backends/files/files.ts` | Lưới |

`path` không được thoát khỏi `cwd`. Nhưng `cwd` của `browse/*` là bất kỳ thư mục tuyệt đối nào đang có.

## 12. Xác thực

File: `server/infra/http/auth-gate.ts`, nối trong `server/index.ts`.

| Method, path | Request | Response | Lỗi | Dùng |
|---|---|---|---|---|
| `GET /auth/login` | `next?` | Trang HTML đăng nhập | - | - |
| `POST /auth/login` | Form urlencoded `token`, `next` | 303 tới `next`, đặt cookie `baton_auth` | 401 (HTML); 429 sau 10 lần sai trong 10 phút | - |
| `/auth/logout` (mọi method) | - | Xóa cookie, 303 tới `/auth/login` | - | - |

Ba route chỉ có khi cổng bật.

| Cấu hình | Hành vi |
|---|---|
| Bind loopback, không có `BATON_AUTH_TOKEN` | Cổng tắt. Request có header proxy bị 403. |
| Có `BATON_AUTH_TOKEN` (tối thiểu 16 ký tự) | Cổng bật, cho cả HTTP và WebSocket. |
| Bind ngoài loopback, thiếu token | Server không khởi động. |

Khi cổng bật:

- Được qua: gọi trực tiếp từ máy này không có header proxy; cookie đúng; hoặc `Authorization: Bearer <token>`.
- Công khai: `/auth/login`, `/auth/logout`, `/manifest.webmanifest`, `/sw.js`, `/icons/*`.
- Bị chặn: `GET` HTML bị chuyển tới `/auth/login?next=...`; còn lại 401 `{error:"Authentication required"}`; WebSocket upgrade 401.
- Cookie: `HttpOnly`, `SameSite=Strict`, 30 ngày.
- Header proxy: `x-forwarded-for`, `forwarded`, `x-real-ip`, `x-forwarded-host`, `tailscale-user-login`.
- **Cảnh báo**: proxy dev trên cùng máy không thêm các header này. Nếu mở proxy đó ra mạng thì cổng bị vượt qua.

## 13. Route chỉ cho agent (frontend không gọi)

Không tính vào số route ở trên.

- `POST /api/hook`, `GET /api/hook`: hook trạng thái. `server/routes/hook-routes.ts`.
- `POST /api/plugin/listSessions`, `readSessionScreen`, `summarizeSession`: cần header phiên. `server/routes/session-peer-routes.ts`.
- `POST /api/plugin/sendToSession`, `waitForSessionReply`: `server/routes/session-ask-routes.ts`. Gửi vào ô không phải con của mình thì chỉ gõ, người dùng bấm Enter. Frontend chưa có route để xem hay duyệt tin chờ.
- `/api/mcp/*`: `server/routes/mcp-routes.ts`.
- `POST /api/rate-limits`: probe báo số đo.

## 14. Lỗi và thiếu đã thấy

Lỗi:

1. `PUT /api/baton/usage` ghi đè `baton-policy.json` khi file JSON hỏng. Mọi thiết lập khác mất. `writeManualPercent` trong `server/baton/policy-store.ts`.
2. Luật dự phòng của thư ký sót tiếng Việt. Đã chạy thử `classifyByRules`: "đổi tên file", "xoá file log" ra `read`; "thiết kế màn hình" ra `light`. Nguyên nhân: `\b` không nhận chữ có dấu ở đầu hoặc cuối từ. Khi Groq lỗi, việc ghi mức nhẹ có thể chạy không cần duyệt.
3. Hai ngưỡng tuổi số đo Claude (60 phút và 6 giờ). Lúc 20:49 ngày 26/11, `baton/status` báo 42% `measured`, còn `rate-limits` trả `claude:null`.
4. `reply` không chặn hộp hỏi quyền (mục 8).
5. `keys` viết liền, không giãn cách và không qua hàng đợi của `text`. TUI có thể nuốt phím hoặc chen vào giữa một lần gửi chữ. Chưa thử với agent thật.
6. Khi `questionPaneEnabled` tắt (mặc định): `reply` vẫn bị chặn bởi hộp `AskUserQuestion`, còn `answer` từ chối. Không trả lời được bằng HTTP.
7. `[chưa commit]` `sessions/active` báo `idle` cho phiên chỉ còn trong tmux (mục 3).

Thiếu cho frontend mới:

- Không có API đổi ngưỡng, Standby, thứ tự agent.
- Không có API xem hoặc duyệt tin agent gửi nhau.
- `POST /api/sessions` và `spawnBackgroundChat` không kèm header phiên đều bỏ qua chính sách Baton. Mọi tiến trình trên máy gọi được, kể cả agent có shell. Tương tự với `reply`.

Nhỏ, hoặc lệch tài liệu:

- `expires` so theo ngày UTC, lệch 9 giờ ở Hàn Quốc.
- Comment ở `app-routes.ts` nói `collection-projects` chỉ trả id và nhãn; thực tế có `cwd`.
- `/auth/*` đứng trước host guard. `/auth/logout` nhận cả `GET`.

## 15. Đang thay đổi lúc viết (26/11, 20:54)

- Phiên khác đang sửa, **chưa commit**: `server/routes/api-sessions-routes.ts` (mới), `app-routes.ts`, `ws-accept.ts`, `server/session/lifecycle.ts`, `registry.ts`, `spawn/issue-session-spawn.ts`, `spawn/issue-spawn-options.ts`.
- Server thật đã trả lời `GET /api/sessions/active` (5 phiên) lúc 20:52. Không thử `POST /api/sessions`.
- `ws-routes.ts` cũng đang sửa. Phần `unplaced` được viết lại hai lần trong vài phút; lúc 20:54 đã nối (`keepUnplacedAgentFor`).
- Sau khi phiên đó commit, nên đối chiếu lại các mục `[chưa commit]`.
- `reply` nhận `key`/`keys` từ commit `4f3f42f`.

## 16. Không đưa vào

Collections, shared apps, ShapeScript, accounting, calendar/Google, feeds, blueprints, wiki, library, skills, issue/PR/GitHub, remote host, bot jobs, notifications, scheduler, header/dir config, cost, whisper/dịch, process page, review loop, và các route file còn lại (`search`, `index`, `lines`, `head`, preview, trash, backup).

## Hộp thư nhạc trưởng ngoài Baton

Nhạc trưởng ngoài Baton dùng đúng `openedBy.sessionId` đã ký khi mở phiên con. Nếu mở một phiên `role:"head"` trong Baton, hộp thư của đầu não mới dùng `sessionId` API trả về; chữ ký người mở chỉ để truy vết. Tin nằm trong `mailbox.sqlite` dưới `BATON_HOME`. Bảng gọi `POST /api/mailbox/<id>/send` với `{"text":"…"}`. Core kiểm Origin như khi Huy sửa chữ ký. Nhạc trưởng trả lời bằng `POST /api/mailbox/<id>/reply` với cùng dạng JSON. `GET /api/mailbox/<id>` trả lịch sử, thời điểm tin tới phiên và trạng thái kết nối. Mã phiên trong URL cần được mã hoá bằng percent-encoding.

**Chờ tin khi rảnh.** Trong phiên ngoài, chạy `python3 /home/dev/projects/baton_old/core/bin/listen.py <id>` bằng công cụ chạy nền của agent. Khi có tin, lệnh in nội dung rồi thoát để đánh thức phiên. Nhạc trưởng trả lời qua API rồi chạy lại lệnh chờ. `BATON_API_URL` trỏ tới core hoặc web proxy, mặc định dùng bảng ở cổng 6856.

**Đọc tin khi đang làm.** Khi muốn bật hook, thêm các mục sau vào danh sách hook hiện có của Claude Code. Thay đường dẫn nếu chạy từ worktree. Có thể dùng một file tạm qua `claude --settings <file.json>` cho riêng phiên đó.

```json
{
  "hooks": {
    "SessionStart": [{"hooks": [{"type": "command", "command": "python3 /home/dev/projects/baton_old/core/bin/mailbox-hook.py"}]}],
    "UserPromptSubmit": [{"hooks": [{"type": "command", "command": "python3 /home/dev/projects/baton_old/core/bin/mailbox-hook.py"}]}],
    "PostToolUse": [{"hooks": [{"type": "command", "command": "python3 /home/dev/projects/baton_old/core/bin/mailbox-hook.py"}]}],
    "Stop": [{"hooks": [{"type": "command", "command": "python3 /home/dev/projects/baton_old/core/bin/mailbox-hook.py"}]}]
  }
}
```

Hook lấy `session_id` từ sự kiện Claude Code. Ba sự kiện đầu thêm tin vào ngữ cảnh. Ở `Stop`, tin mới yêu cầu Claude đọc tiếp một lượt. Khi Baton tắt hoặc hộp thư trống, hook thoát im. [Tài liệu hook của Claude Code](https://code.claude.com/docs/en/hooks)

**Trạng thái trên bảng.** “Nhận tin ngay” khi lệnh chờ còn báo sống. “Đang làm, đọc tin sau lượt này” khi hook vừa chạy. “Chưa kết nối” khi không còn tín hiệu. Cả hai đường nhận dùng `POST …/receive` với `via` là `listen` hoặc `hook`. Core giữ riêng lô tin cho bên nhận trong 10 giây. Bên nhận in được tin mới gửi `POST …/ack` với `receipt`. Nếu bị ngắt trước khi xác nhận, tin được giao lại.

## Bàn giao nhạc trưởng (core mới)

Khi Huy muốn đổi người điều phối (ví dụ Claude Huy hết quota), dùng đúng ID phiên hiện tại; ngoài Baton lấy `session_id` thật, trong Baton lấy `$BATON_SESSION_ID`. Không tạo ID mới, không giả `Origin`, không ký hộ phiên của nhạc trưởng khác.

Một lệnh từ trong hoặc ngoài Baton:
```bash
python3 /home/dev/projects/baton_old/core/bin/handoff.py --from '<id phiên hiện tại>' --to claude:capped-2 --name Claude --cwd /home/dev/projects/baton_old
```
`--to` nhận `agent[:account]`, `auto`, hoặc UUID phiên có sẵn. Tài khoản chỉ là ví dụ; kiểm quota trước, không cố định ai làm nhạc trưởng. Phiên đích được đặt role head. Agent chỉ dùng phiên đích do chính phiên nguồn mở; Huy trên bảng được chọn phiên khác. Trong Baton có thể bỏ `--from`. Thêm `--note 'việc dở chỉ phiên này biết'` khi ngữ cảnh chưa ghi vào kế hoạch. Khi thử worktree, dùng đường dẫn helper trong worktree và `--base http://127.0.0.1:<cổng thử>`.

Đích mới mặc định là hộp thoại, thêm `--kind terminal` để dùng tmux. Đích có sẵn giữ nguyên loại. Lệnh gọi `POST /api/head/<id cũ>/handoff` với `openedBy:{agent,sessionId:<id cũ>}` và `agent/account` hoặc `sessionId` đích. Baton mở role head, chuyển chữ ký phiên con (giữ `originalOpenedBy`), kế hoạch, đợt nghiệm thu và hộp thư. Brief tự sinh lưu ở `briefPath`, gồm phiên con, việc dở, kế hoạch và tin chưa đọc; phiên mới nhận lệnh đọc file đó. Phiên cũ được đánh dấu `handedOffTo`; tin Huy gửi qua ID cũ chuyển đến hộp thư mới, hook cũ không nhận tiếp.

Đọc phản hồi: `sessionId` là đầu não mới. `briefDelivered:true` nghĩa là đã gửi lệnh đọc brief, chưa xác nhận agent hiểu hay làm xong. `false` (helper thoát mã 2) nghĩa là chuyển quyền đã xong nhưng chưa gửi được brief: dùng `briefPath` để gửi lại cho **phiên mới**, không gọi lại bàn giao từ ID cũ. Mã 403: sai chủ; 409: đã bàn giao, đích có kế hoạch/đợt nghiệm thu hoặc core đang kiểm, không chiếm quyền; quota lỗi giữ nguyên nhóm cũ. Nếu route trả 404, bản core đang chạy chưa hỗ trợ API này.

### Phiên có thể treo

Trên `GET /api/sessions/active`, `GET /api/chat/sessions` và chi tiết hộp thoại, đọc `status` để hiển thị. Trường này theo `state`, riêng phiên `working` không đổi nội dung terminal hoặc không có sự kiện hộp thoại sau `stallMinutes` phút sẽ trả `"co-the-treo"`. Đặt `stallMinutes` ở cấp gốc của `baton-policy.json` (số dương, mặc định 5). Cảnh báo tự hết khi có tiến triển. `state` vẫn là `working` để bộ canh hạn mức và nghiệm thu biết tiến trình còn chạy.

### Sự cố hết hạn mức

Khi CLI báo hết hạn mức, Baton ghi tài khoản vào `quota-hits.json`. Lúc gửi tin tiếp theo, Baton giữ ID phiên và mở hội thoại mới trên tài khoản đủ điều kiện. Yêu cầu trước chỉ làm ngữ cảnh. Nếu có `order`, Baton xét lần lượt tên agent hoặc khoá tài khoản trong danh sách này. Nếu thiếu `order`, Baton xét các tài khoản cùng agent theo `accounts`. Phiên kiểm luôn giữ nguyên agent. Khi tự chuyển, Tài khoản hạn chế quota phải có số đo mới của cả hai cửa sổ dưới 80% và dưới ngưỡng riêng.

API trả 409 khi không thể chuyển an toàn, kể cả terminal cũ thiếu thông tin khởi chạy hoặc đang có bản nháp. Phiên đầu não terminal dùng luồng bàn giao bên dưới.

Core quét các phiên terminal mỗi 10 giây và lưu từng lần chạm vào `quota-incidents.json` trong thư mục trạng thái của Baton. Mỗi bản ghi có ID sự cố, phiên, tài khoản, giờ phát hiện, giờ hồi, nguồn giờ hồi (`explicit`), trạng thái, lý do và số lượt tiếp tục.

`quotaWatch.resumeWithinMin` trong `baton-policy.json` mặc định là 45 phút. Core chỉ gõ “tiếp tục” sau giờ hồi đã đọc được, khi xác nhận đúng CLI, ô nhập trống và chính sách tài khoản cho phép. Mỗi sự cố có một lượt, mỗi phiên có ba lượt trong 24 giờ. Khi phải báo, người mở nhận một tin qua mailbox hiện tại của mình. Phiên mở từ bảng chỉ ghi sự cố nếu không có người nhận.

Với phiên head, core dùng ID sự cố cho phiên đích, chọn theo vai head và chuyển quyền qua cùng cơ chế với API bàn giao. Toàn core có ba lượt tự bàn giao trong 24 giờ. Chữ ký cũ mở phiên con trả 409. Khi chọn tài khoản cùng agent, hai cửa sổ đều phải có số đo mới dưới ngưỡng mới dùng giờ hồi 5 giờ để phá hoà. Xem lý do trong `autoPick.reason`.
