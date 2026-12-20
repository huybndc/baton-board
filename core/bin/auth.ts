// Remote sign-in from the terminal on this machine: `node bin/auth.ts set | status | revoke-all`.
// The password is typed hidden and never lands in shell history.
import readline from "node:readline";
import { authFile, passwordSet, PasswordRule, revokeAll, setPassword } from "../src/auth.ts";

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const out = rl as unknown as { _writeToOutput: (s: string) => void };
    let muted = false;
    out._writeToOutput = (s: string) => {
      if (!muted || s.includes("\n")) process.stdout.write(muted ? "\n" : s);
    };
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
    muted = true;
  });
}

const cmd = process.argv[2];
if (cmd === "set") {
  const a = await askHidden("Mật khẩu mới: ");
  const b = await askHidden("Nhập lại: ");
  if (a !== b) {
    console.error("Hai lần nhập không khớp. Chưa đổi gì.");
    process.exit(1);
  }
  try {
    await setPassword(a);
  } catch (e) {
    if (e instanceof PasswordRule) {
      console.error(`Chưa đặt được: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
  console.log(`Đã đặt. Mọi thiết bị đang vào từ xa đã bị đăng xuất. (${authFile()})`);
} else if (cmd === "status") {
  console.log(passwordSet() ? "Đã có mật khẩu truy cập từ xa." : "Chưa có mật khẩu: mở từ xa đang bị chặn.");
} else if (cmd === "revoke-all") {
  revokeAll();
  console.log("Đã đăng xuất mọi thiết bị.");
} else {
  console.log("Dùng: node bin/auth.ts set | status | revoke-all");
  process.exit(cmd ? 1 : 0);
}
