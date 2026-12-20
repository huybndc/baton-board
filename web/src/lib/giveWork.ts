import type { TurnSettings } from "../../../shared/dialogOptions";
import type { Session } from "../fixtures/data";
import { getBatonStatus, sendChat, sendTerminalReply, startSession } from "./batonApi.ts";
import { pickHead, type HeadPick } from "./headPick.ts";
import { HEAD_BRIEF } from "./mindMap.ts";
import { sessionId } from "./opener.ts";

const BATON = "/home/dev/projects/Baton";
export const PROJECTS: { name: string; cwd: string }[] = [
  { name: "Baton", cwd: BATON },
  { name: "Alpha", cwd: "/home/dev/projects/work/alpha_app" },
  { name: "Prompting", cwd: "/home/dev/projects/Prompting" },
  { name: "Beta", cwd: "/home/dev/projects/Beta" },
  { name: "Gamma", cwd: "/home/dev/projects/Gamma" },
  { name: "Epsilon", cwd: "/home/dev/projects/work/epsilon_app" },
  { name: "Delta", cwd: "/home/dev/projects/work/delta_app" },
  { name: "Mini projects", cwd: "/home/dev/projects/mini-projects" },
];

/** One line for the head: the job, the projects, and whether to ask before opening sessions. */
export function jobLine(text: string, projects: string[], askFirst = false): string {
  const job = text.replace(/\s+/g, " ").trim();
  const locations = projects.map(name => {
    const match = PROJECTS.find(p => p.name === name);
    return match ? name + " (" + match.cwd + ")" : name;
  });
  const where = locations.length ? `Dự án: ${locations.join(", ")}.` : "Dự án: bạn tự đoán.";
  const ask = askFirst ? "Ghi câu cần tôi chốt vào kế hoạch (có block) và chờ tôi trả lời trước khi mở phiên." : "Không cần hỏi, mở phiên luôn.";
  return `Việc mới từ Huy: ${job} ${where} ${ask} Tối đa 4 khối, mỗi khối một việc.`;
}

/** Open a new head on the agent the policy's order and quota pick (see headPick.ts). */
export async function startHead(prompt: string, title: string, pick?: HeadPick | null, options: { model?: string; mode?: string } = {}) {
  const p = pick ?? pickHead(await getBatonStatus());
  if (!p) throw new Error("Không agent nào còn hạn mức để làm nhạc trưởng. Xem Hạn mức nhanh ở thanh bên.");
  const brief = p.agent === "copilot" ? HEAD_BRIEF : `Bạn là đầu não Baton. Đọc ${BATON}/docs/DIEU-PHOI.md và làm đúng vai đầu não: ký $BATON_SESSION_ID, tối đa 3 cấp, ghi kế hoạch trước khi mở từ 2 phiên, không tự code.`;
  const text = prompt.startsWith(HEAD_BRIEF) ? brief + prompt.slice(HEAD_BRIEF.length) : `${brief} ${prompt}`;
  const model = p.agent === "copilot" ? { model: "claude-sonnet-5.5", effort: "medium" } : {};
  return startSession({ role: "head", agent: p.agent, account: p.accountId, cwd: BATON, prompt: text, title, ...model, ...options });
}

export async function sendWork(brain: Pick<Session, "kind" | "uid">, line: string, images: string[] = [], settings?: TurnSettings) {
  const target = sessionId(brain.uid);
  if (brain.kind === "dialog" || brain.uid.startsWith("chat:")) {
    await sendChat(target, line, images, settings);
  } else {
    await sendTerminalReply(target, { text: line, submit: true, ...(images.length ? { images } : {}) });
  }
}
