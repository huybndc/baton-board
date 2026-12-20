# Chuẩn thiết kế Baton

Áp dụng cho web React của Baton. Ba màn Điều phối phiên, Chi tiết phiên và Hộp duyệt lệnh theo Bản chọn Orca ngày 14/12, ảnh laptop-23, 25, 27. Màu sáng theo laptop-21. Các màn khác dùng chung font và token nền.

## 1. Thương hiệu

- **Tên**: Baton. Chỉ khai báo ở `app/src/config/brand.ts`. Repo, thư mục `baton_old` và nhánh git vẫn giữ tên cũ.
- **Logo**: ô vuông bo góc màu mực, bên trong là lưới 2×2. Ô dưới trái viền xanh, ô trên phải viền tím, nối với nhau bằng một thanh chéo gradient (gậy tiếp sức). Không xoay, không đổi màu thanh, không kéo méo. Nguồn SVG: symbol `bt-mark` trong `app/src/config/baton-sprite.svg` (favicon: `baton-mark.svg`); component hiển thị: `app/src/components/BrandMark.vue`.
- **Kích cỡ logo**:

| Vị trí | Logo | Chữ "Baton" |
|---|---|---|
| Thanh tiêu đề laptop | 24px | 16px, đậm 700 |
| Tiêu đề trên điện thoại | 28px | 20px, đậm 700 |
| Tab trình duyệt (favicon) | 16px | không có chữ |
| Màn hình chính, PWA | 128/192/512px | không có chữ |

- **Màu thương hiệu**: Mực `#16181D`, Xanh tiếp sức `#4DAAFC`, Tím nhận việc `#A371F7`, Nút chính `#0078D4`. Màu thương hiệu chỉ dùng cho logo, nút chính và vạch bàn giao trong SPEC. Phần còn lại dùng màu giao diện ở mục 5.
- **Logo agent**: lấy từ Lobe Icons (giấy phép MIT), giữ màu gốc. Đặt trong ô nền `#24262B`, viền trong 1px `#FFFFFF17`. Riêng Codex có sẵn nền nên không đặt ô.
  - Ô 16px, đệm 2px, bo 4px: sidebar, header ô, tab.
  - Ô 20px, đệm 2px, bo 4px: bảng trong Cài đặt.
  - Ô 28px, đệm 5px, bo 8px: danh sách trên điện thoại.

## 2. Chữ

| Token | Laptop | Dòng | Dùng cho |
|---|---|---|---|
| `xs` | 12px | 16px | nhãn mục viết hoa, huy hiệu, chú thích, phím tắt |
| `sm` | 12px | 16px | thông tin phụ, nút, ô nhập, status bar, đường dẫn |
| `md` | 13px | 20px | chữ chính: danh sách phiên, chat, nội dung trang |
| `lg` | 15px | 20px | tiêu đề card, tiêu đề hộp thoại |
| `xl` | 20px | 28px | tiêu đề trang (Cài đặt, Bàn giao, Lịch sử) |
| `2xl` | 28px | 36px | tiêu đề lớn trên điện thoại, số liệu lớn |

- Điện thoại tăng một bậc: chữ phụ 13px, chữ chính 15px, tiêu đề màn 17px, tiêu đề lớn 28px. Vùng bấm tối thiểu 44px.
- Độ đậm: 400 cho chữ thường; 600 cho tiêu đề, nhãn mục và tên agent; 700 chỉ cho chữ "Baton" và số lớn.
- Hai token duy nhất là `--bt-font-ui` (Geist Variable) và `--bt-font-mono` (Geist Mono). Web đóng gói cả hai ở `public/fonts` theo OFL 1.1. Chữ Hàn dùng font hệ thống.
- Dùng Geist cho nhãn, đường dẫn, phần trăm, trần, thời gian và số token. Chỉ dùng Mono cho terminal, mã và tên model. Tắt ligature. Terminal mặc định 14px, giữ bảng màu Dịu mắt và cỡ chữ người dùng đã chọn.
- Nội dung hội thoại và ô nhập dùng 15/24px. Nút và thông tin phụ dùng 12/16px. Tên phiên dùng 13/20px, câu hỏi dùng 20/28px. Không viết hoa cả nhãn.

## 3. Khoảng cách

- Lưới 4px. Các bước được dùng: **4, 8, 12, 16, 20, 24, 32**. Chỉ control dày (huy hiệu, nút nhỏ, phím tắt) mới được dùng nửa bước 2 và 6.
- Không dùng 3, 5, 7, 9, 10, 11, 13, 14, 18 hay 22px.
- Lề trong cố định:
  - Sidebar: 12px hai bên; phiên con thụt 24px.
  - Header ô và thanh công cụ: 12px hai bên, 8px giữa các phần tử.
  - Ô terminal và chat: 12px.
  - Trang xem một phiên: lề 12px; khung terminal rộng theo vùng làm việc; chữ hội thoại và ô nhập nằm trong cột 768px căn giữa; khung terminal rộng hết khung.
  - Trang (Cài đặt, Bàn giao, Lịch sử): 24px, rộng tối đa 840px.
  - Card: 16px, cách nhau 12px.
- Khoảng giữa các nhóm: 16px trong sidebar, 24px trên trang.
- Code Tailwind dùng thang có sẵn: `1` = 4px, `2` = 8px, `3` = 12px, `4` = 16px, `5` = 20px, `6` = 24px, `8` = 32px; nửa bước là `0.5` và `1.5`.

## 4. Khung Orca

- Thanh bên 288px, hàng thương hiệu 60px, điều hướng 32px, phiên 48px. Linh vật 24px trong cây và 20px trên tab. Phiên cùng dự án nằm trong một nhánh, con thụt vào và có đường nối.
- Tiêu đề cao 52px, hàng tab 44px. Thanh Hội thoại / Terminal rộng 176px nằm cuối hàng, nền trượt khi đổi chế độ. Giảm chuyển động thì đổi ngay.
- Tin của bạn bo 12px, đệm 12px và 16px, rộng tối đa 85%. Câu trả lời để trần. Ô nhập bo 16px, đệm 12px, nút gửi tròn 32px. Hàng phím chỉ ở Terminal.
- Thẻ câu hỏi rộng tối đa 704px, bo 16px, đệm 24px. Mỗi lựa chọn cao tối thiểu 52px. Nút thường cao 28px, bo 6px hoặc 8px. Thanh hạn mức dưới cùng cao 40px, vạch tuần cao 4px.

## 5. Màu giao diện

Token trong `web/src/theme.css`. Cột tối là nền chính của bản duyệt. Theo máy, Sáng và Tối vẫn dùng lựa chọn đã lưu.

| Token | Tối | Sáng |
|---|---|---|
| `--k-bg` | #151515 | #ffffff |
| `--k-side` | #202020 | #f3f4f6 |
| `--k-ink` | #f0f0f0 | #1f2430 |
| `--k-mute` | #b3b3b3 | #586072 |
| `--k-line` | #353535 | #e2e5ea |
| `--k-selected` | #303030 | #e4e9f5 |
| `--k-hover` | #383838 | #eceff5 |
| `--k-me` | #262626 | #f4f6f9 |
| `--k-entry` | #202020 | #ffffff |
| `--k-action` | #efefef | #1f5fe0 |
| `--k-caution` | #ebc77b | #8a5200 |

Màu cam dành cho Claude. Chữ thường cần đạt tương phản 4,5:1. Mọi giá trị màu nằm trong token, không đặt mã màu trong component.
