export type Section = "result" | "waiting" | "checked" | "note" | "cleanup";
export type SessionReport = {
  path:string; title:string; project:string; agent:string; source:string;
  created:string; seen:string; done:string; pendingNotes:number;
  sections: Record<Section,string>;
};

export function reportGroups(rows: SessionReport[], archive: boolean) {
  if (archive) return [{ label:"", rows:[...rows].sort((a,b) => Date.parse(b.done) - Date.parse(a.done)) }];
  return [
    { label:"Ghi chú chưa xử lý", rows:rows.filter(r => r.pendingNotes) },
    { label:"Chưa xem", rows:rows.filter(r => !r.pendingNotes && !r.seen) },
    { label:"Đã xem", rows:rows.filter(r => !r.pendingNotes && r.seen) },
  ].filter(group => group.rows.length);
}

export function reportSource({source,agent}: SessionReport) {
  const name = agent.charAt(0).toUpperCase() + agent.slice(1);
  switch (source) {
    case "baton": return name + " qua Baton";
    case "routine-mac": return "Routine Mac";
    case "claude-desktop": return "Claude desktop";
    case "night": return "Báo cáo đêm";
    default: return name;
  }
}

export function reportTime(created:string, now = new Date()) {
  const date = new Date(created);
  const time = date.toTimeString().slice(0,5);
  return date.toDateString() === now.toDateString() ? time : `${date.getDate()}/${date.getMonth()+1} - ${time}`;
}

export function daysLeft(done:string, now = Date.now()) {
  return Math.max(0, Math.ceil(7 - (now - Date.parse(done)) / 86400000));
}

// Keep handled conversations together. Only unanswered lines get the yellow marker.
export function reportText({sections}: SessionReport) {
  const pending:string[] = [];
  const body = {...sections};
  for (const key of Object.keys(body) as Section[]) {
    body[key] = (body[key] || "").split(/\r?\n/).filter((line,i,lines) => {
      if (!line.startsWith("->") || lines[i+1]?.startsWith("<-")) return true;
      pending.push(line);
      return false;
    }).join("\n").trim();
  }
  return {body,pending};
}
