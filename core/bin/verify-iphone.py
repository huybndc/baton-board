"""Capture the live Baton home screen from S3's E2E queue."""
import json
import os
from pathlib import Path
import subprocess
import sys

from PIL import Image

URL = "https://baton.example.ts.net:8443"
DEVICE = "iPhone 16 Pro"
SIZE = (1206, 2622)  # 402 x 874 pt @3x
IOS_SIM = os.environ.get("BATON_IOS_SIM", str(Path.home() / ".local/bin/ios-sim"))
# Cover the Mac lock (60s), SSH keepalive (120s) and a cold Appium launch.
SIM_TIMEOUT = "300s"


def simulate(action, source, destination, *options):
    # GNU timeout signals the whole process group, including ssh/scp.
    result = subprocess.run(["timeout", "-k", "10s", SIM_TIMEOUT, IOS_SIM, action, source, destination, *options],
                            stdin=subprocess.DEVNULL, capture_output=True, text=True)
    if result.returncode:
        if result.returncode in (124, 137):
            raise ValueError(f"ios-sim {action} - Mac không phản hồi")
        # The Linux wrapper prints "Flow output saved" even when Appium fails.
        if action == "flow" and (destination / "report.json").is_file():
            report = json.loads((destination / "report.json").read_text())
            reason = report.get("fatal") or next((s.get("error") for s in report.get("steps", []) if s.get("error")), None)
            if reason:
                raise ValueError(f"Appium - {str(reason).splitlines()[0][:160]}")
        lines = (result.stderr.strip() or result.stdout.strip()).splitlines()
        reason = lines[-1][:160] if lines and not lines[-1].startswith("Flow output saved") else f"mã {result.returncode}"
        raise ValueError(f"ios-sim {action} - {reason}")


def check_image(path):
    with Image.open(path, formats=["PNG"]) as image:
        if image.size != SIZE:
            raise ValueError(f"{path.name} - {image.width} × {image.height}, cần 1206 × 2622")
        # Ignore Safari chrome and the status bar. Composite transparency on white.
        content = image.crop((0, image.height // 6, image.width, image.height * 5 // 6)).convert("RGBA")
        paper = Image.new("RGB", content.size, "white")
        paper.paste(content, mask=content.getchannel("A"))
        low, high = paper.convert("L").getextrema()
        if high - low < 16:  # A blank screen can have slight background shading.
            raise ValueError(f"{path.name} - ảnh trắng hoặc một màu")


def check_theme(steps, theme):
    by_action = {step["action"]: step for step in steps}
    widths = by_action["eval"]["result"]
    if widths["theme"] != theme:
        raise ValueError(f"Sai giao diện {theme}")
    summary = [theme]
    for key, label in (("body", "thân trang"), ("quota", "thanh hạn mức")):
        scroll, client = widths[key]
        if not all(type(n) is int and n > 0 for n in (scroll, client)):
            raise ValueError(f"Thiếu số đo {label}")
        if scroll > client:
            raise ValueError(f"Tràn ngang {label} - {scroll} > {client} px")
        summary.append(f"{label} {scroll}/{client} px")
    audit = by_action["audit"]["audit"]
    if audit["errors"] != [] or audit["zoomInputsCount"] != 0 or audit["overflowX"] is not False:
        raise ValueError("Safari báo lỗi console, phóng to ô nhập hoặc tràn ngang - xem report.json")
    return " - ".join(summary)


def verify(out):
    url = URL
    if os.environ.get("BATON_IOS_FORWARDED") == "1":
        # An isolated worktree may be forwarded to the same loopback port on Mac.
        port = int(os.environ.get("BATON_PORT", "6856"))
        if port == 6856 or not 1 <= port <= 65535:
            raise ValueError("Cần cổng riêng cho bản thử")
        url = f"http://127.0.0.1:{port}/"

    # Cold Safari can still be starting when ios-sim shot takes its fixed-time PNG.
    # Wait for the rendered app in each theme, even when the network stays busy (SSE).
    themes = ("light", "dark")
    steps = []
    for theme in themes:
        steps.extend([
            {"action": "appearance", "value": theme},
            {"action": "waitFor", "selector": f'html[data-theme="{theme}"] footer.orca-quota'},
            {"action": "screenshot", "name": f"iphone-{theme}"},
            {"action": "eval", "script": """
                const size = el => [el.scrollWidth, el.clientWidth];
                return {theme: document.documentElement.dataset.theme,
                        body: size(document.body), quota: size(document.querySelector('footer.orca-quota'))};
            """},
            {"action": "audit"},
        ])
    spec = out / "iphone-flow.json"
    spec.write_text(json.dumps({"url": url, "device": DEVICE, "appearance": themes[0], "steps": steps}))
    simulate("flow", spec, out)
    report = json.loads((out / "report.json").read_text())
    results = report["steps"]
    if (report["ok"] is not True or len(results) != len(steps) or
            any(r["ok"] is not True or r["action"] != s["action"] for r, s in zip(results, steps))):
        raise ValueError("Appium báo lỗi hoặc thiếu bước - xem report.json")
    details = []
    for theme in themes:
        check_image(out / f"iphone-{theme}.png")
    count = len(steps) // len(themes)
    for i, theme in enumerate(themes):
        details.append(check_theme(results[i * count:(i + 1) * count], theme))
    print(f"1206 × 2622 - iphone-dark.png - iphone-light.png - {url} - " + " - ".join(details))


if __name__ == "__main__":
    try:
        verify(Path(sys.argv[1]))
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(f"iPhone - {error}")
