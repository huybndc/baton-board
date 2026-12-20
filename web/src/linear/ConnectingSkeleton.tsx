/** Khung xương hiện khi chờ máy chủ Baton trả lần đầu: đúng bố cục thật, không dùng dữ liệu mẫu. */
export function ConnectingSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div role="status" aria-busy="true" aria-live="polite" className="flex flex-col gap-3">
      <div className="ln-sk-status">
        <span className="ln-sk-pulse" />
        Đang nối máy chủ Baton… Các phiên tmux vẫn chạy bình thường.
      </div>
      <div className="ln-sk-quotas">
        {[60, 70, 55, 65].map((w) => (
          <div key={w} className="ln-card ln-sk-quota">
            <div className="ln-sk" style={{ height: 12, width: `${w}%` }} />
            <div className="ln-sk" style={{ height: 5 }} />
          </div>
        ))}
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="ln-card ln-sk-row">
          <div className="ln-sk" style={{ height: 22, width: 22 }} />
          <div className="flex flex-col gap-2">
            <div className="ln-sk" style={{ height: 13, width: `${52 - i * 7}%` }} />
            <div className="ln-sk" style={{ height: 10, width: "28%" }} />
          </div>
          <div className="ln-sk" style={{ height: 12 }} />
        </div>
      ))}
    </div>
  );
}
