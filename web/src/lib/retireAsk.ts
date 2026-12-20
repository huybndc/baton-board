// Câu hỏi lại của nút "Cho nghỉ". `sessionCount` tính cả phiên nhạc trưởng (như MindMap.sessionCount).
export function retireAsk(inBaton: boolean, sessionCount: number): { title: string; body: string } {
  if (!inBaton) return { title: "Gỡ nhạc trưởng khỏi bảng?", body: "Kế hoạch cất đi, lấy lại được." };
  const kids = Math.max(0, sessionCount - 1);
  const head = "Phiên nhạc trưởng đóng lại, kế hoạch cất đi.";
  return { title: "Cho nhạc trưởng nghỉ?", body: kids > 0 ? `${head} ${kids} phiên con vẫn chạy và chuyển sang Việc lẻ.` : head };
}
