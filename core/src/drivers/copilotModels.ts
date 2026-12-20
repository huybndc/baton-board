import { spawn } from "node:child_process";
import type { DialogModel } from "../dialogModels.ts";

/** The SDK's read-only models.list includes thought levels for every model. ACP exposes only the active one's. */
export function copilotModels(bin: string, cwd: string, env: NodeJS.ProcessEnv): Promise<DialogModel[]> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ["--headless", "--stdio"], { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
    const timer = setTimeout(() => finish(new Error("Copilot chưa trả danh sách model.")), 15000);
    function finish(error?: Error, models?: DialogModel[]) {
      clearTimeout(timer);
      p.kill();
      if (error) reject(error);
      else resolve(models ?? []);
    }
    p.on("error", finish);
    p.stdin.on("error", finish);
    p.on("close", () => { clearTimeout(timer); reject(new Error("Copilot đã đóng kết nối danh mục.")); });
    let data: Buffer = Buffer.alloc(0);
    p.stdout.on("data", (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      if (data.length > 4_000_000) return finish(new Error("Danh mục Copilot quá lớn."));
      for (;;) {
        const split = data.indexOf("\r\n\r\n");
        if (split < 0) return;
        const length = Number(/^Content-Length:\s*(\d+)$/im.exec(data.toString("ascii", 0, split))?.[1]);
        if (!Number.isSafeInteger(length)) return finish(new Error("Phản hồi danh mục Copilot không hợp lệ."));
        const end = split + 4 + length;
        if (data.length < end) return;
        try {
          const message = JSON.parse(data.toString("utf8", split + 4, end));
          data = data.subarray(end);
          if (message.id !== 1) continue;
          if (!Array.isArray(message.result?.models)) return finish(new Error("Không đọc được danh mục Copilot."));
          const models: DialogModel[] = message.result.models.filter((m: any) => typeof m.id === "string" && m.policy?.state !== "disabled")
            .map((m: any) => ({ id: m.id, label: m.name || m.id, efforts: m.supportedReasoningEfforts ?? [], defaultEffort: m.defaultReasoningEffort }));
          return finish(undefined, models);
        } catch (error) { return finish(error as Error); }
      }
    });
    const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "models.list", params: {} });
    p.stdin.write(`Content-Length: ${Buffer.byteLength(request)}\r\n\r\n${request}`);
  });
}
