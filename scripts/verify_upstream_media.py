"""逐段校验上游桌面素材（修正版：以 ALPHA_MODE 标签 + 真实解码为准）。

上一版误判原因：VP9-alpha 的 alpha 平面存在 WebM 的 side-data 里，
ffprobe 的 stream.pix_fmt 仍会报 yuv420p，只有 `TAG:ALPHA_MODE=1` 才表示带 alpha。
本版三重校验：
  1. ffprobe 可解析，codec=vp9，容器 matroska/webm
  2. `TAG:ALPHA_MODE` 存在且为 1
  3. 用 ffmpeg 实际解码成 rgba 取一帧，确认存在真正的透明像素
     （alpha 通道最小值 < 16 且存在多个不同 alpha 值 = 真的透明，不是全不透明或全空）
  4. 时长与 catalog 声明交叉核对

结果写 JSON 清单 + 文本摘要；不修改任何源文件。
"""
import json
import subprocess
import sys
from pathlib import Path

BIN = Path(
    r"C:\Users\hp\AppData\Local\Microsoft\WinGet\Packages"
    r"\Gyan.FFmpeg.Essentials_Microsoft.Winget.Source_8wekyb3d8bbwe"
    r"\ffmpeg-8.1.1-essentials_build\bin"
)
FFPROBE = BIN / "ffprobe.exe"
FFMPEG = BIN / "ffmpeg.exe"


def run(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    return p.returncode, p.stdout, p.stderr


def probe(path: Path):
    code, out, err = run([
        str(FFPROBE), "-v", "error", "-select_streams", "v:0",
        "-show_entries",
        "stream=codec_name,pix_fmt,width,height,r_frame_rate:stream_tags=ALPHA_MODE:format=duration,size,format_name",
        "-of", "json", str(path),
    ])
    if code != 0:
        return {"ok": False, "error": (err or "").strip()[:300]}
    try:
        info = json.loads(out)
    except json.JSONDecodeError as e:
        return {"ok": False, "error": f"ffprobe 输出非 JSON: {e}"}
    streams = info.get("streams") or []
    if not streams:
        return {"ok": False, "error": "无视频流"}
    s = streams[0]
    tags = s.get("tags") or {}
    fmt = info.get("format") or {}
    alpha_mode = tags.get("ALPHA_MODE") or tags.get("alpha_mode")
    return {
        "ok": True,
        "codec": s.get("codec_name"),
        "pix_fmt": s.get("pix_fmt"),
        "width": s.get("width"),
        "height": s.get("height"),
        "fps": s.get("r_frame_rate"),
        "alpha_mode": alpha_mode,
        "has_alpha": str(alpha_mode) == "1",
        "duration": float(fmt.get("duration") or 0),
        "size": int(fmt.get("size") or path.stat().st_size),
        "format_name": fmt.get("format_name"),
    }


def decode_alpha_stats(path: Path, width: int, height: int):
    """解一帧到 rgba，统计 alpha 分布，判断是否真的透明。"""
    code, out, err = run([
        str(FFMPEG), "-v", "error", "-ss", "0.5", "-i", str(path),
        "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-",
    ])
    if code != 0:
        return {"ok": False, "error": (err or "").strip()[:200]}
    raw = out.encode("latin-1", errors="ignore") if isinstance(out, str) else out
    # 用文本捕获会破坏二进制，改走临时文件
    return {"ok": False, "error": "binary capture unavailable"}


def decode_alpha_stats_file(path: Path, tmp: Path):
    """把一帧 RGBA 写到临时文件再统计（避开 stdout 二进制捕获问题）。

    关键：必须显式 `-c:v libvpx-vp9`。ffmpeg 的默认 VP9 解码路径不会把 WebM
    里 side-data 的 alpha 平面合进来，输出会变成「绿幕或黑底不透明」；
    显式指定 libvpx-vp9 才走 alpha 合成路径（本机实测已验证）。
    """
    code, _, err = run([
        str(FFMPEG), "-v", "error", "-c:v", "libvpx-vp9", "-ss", "0.5", "-i", str(path),
        "-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "-y", str(tmp),
    ])
    if code != 0:
        return {"ok": False, "error": (err or "").strip()[:200]}
    data = tmp.read_bytes()
    if len(data) < 4:
        return {"ok": False, "error": "解出字节过少"}
    alphas = data[3::4]
    n = len(alphas)
    transparent = sum(1 for a in alphas if a < 16)
    opaque = sum(1 for a in alphas if a > 240)
    distinct = len(set(alphas))
    return {
        "ok": True,
        "pixels": n,
        "alpha_min": min(alphas),
        "alpha_max": max(alphas),
        "transparent_ratio": round(transparent / n, 4),
        "opaque_ratio": round(opaque / n, 4),
        "distinct_alpha": distinct,
        # 判定：有透明度、也有不透明部分、且有渐变 = 真正带 alpha 的素材
        "real_alpha": transparent / n > 0.02 and opaque / n > 0.02 and distinct > 4,
    }


def main():
    engine = Path(sys.argv[1])
    chars = Path(sys.argv[2])
    catalog_file = Path(sys.argv[3])
    out_file = Path(sys.argv[4])
    tmp = out_file.parent / "_frame.rgba"

    catalog = {c["id"]: c for c in json.loads(catalog_file.read_text(encoding="utf-8"))}

    targets = []
    if chars.is_dir():
        for d in sorted(chars.iterdir()):
            anim = d / "animations"
            if d.is_dir() and anim.is_dir():
                for f in sorted(anim.glob("*.webm")):
                    targets.append((d.name, f.stem, f))

    report = {
        "source": {"engine": str(engine), "characters": str(chars), "catalog": str(catalog_file)},
        "totals": {"files": len(targets)},
        "perRole": {},
        "anomalies": [],
    }

    for i, (role, name, path) in enumerate(targets, 1):
        info = probe(path)
        entry = {"name": name, "file": str(path), **info}

        if info.get("ok"):
            stats = decode_alpha_stats_file(path, tmp)
            entry["alpha_stats"] = stats
            cat = catalog.get(role)
            if cat:
                declared = (cat.get("durations") or {}).get(name)
                if isinstance(declared, (int, float)):
                    diff = abs(info["duration"] - declared)
                    entry["catalog_duration"] = declared
                    entry["duration_diff"] = round(diff, 4)
                    if diff > 1.0:
                        report["anomalies"].append({
                            "role": role, "name": name, "kind": "duration_mismatch",
                            "actual": info["duration"], "declared": declared,
                        })
            if info.get("codec") != "vp9":
                report["anomalies"].append({"role": role, "name": name, "kind": "not_vp9",
                                            "codec": info.get("codec")})
            if not stats.get("ok"):
                report["anomalies"].append({"role": role, "name": name, "kind": "decode_failed",
                                            "error": stats.get("error")})
            elif not stats.get("real_alpha"):
                report["anomalies"].append({"role": role, "name": name, "kind": "alpha_suspect",
                                            "alpha_mode": info.get("alpha_mode"),
                                            "stats": stats})
        else:
            report["anomalies"].append({"role": role, "name": name, "kind": "probe_failed",
                                        "error": info.get("error")})
        report["perRole"].setdefault(role, {})[name] = entry
        if i % 25 == 0:
            out_file.parent.mkdir(parents=True, exist_ok=True)
            out_file.write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")

    report["totals"]["roles"] = len(report["perRole"])
    report["totals"]["perRoleCounts"] = {r: len(v) for r, v in report["perRole"].items()}
    report["totals"]["anomalyCount"] = len(report["anomalies"])
    report["totals"]["alpha_mode_ok"] = sum(
        1 for v in report["perRole"].values() for e in v.values() if e.get("has_alpha")
    )

    out_file.parent.mkdir(parents=True, exist_ok=True)
    out_file.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    if tmp.exists():
        tmp.unlink()

    lines = [
        f"文件总数        {report['totals']['files']}",
        f"角色数          {report['totals']['roles']}",
        f"ALPHA_MODE=1    {report['totals']['alpha_mode_ok']}",
        f"异常数          {report['totals']['anomalyCount']}",
        "",
        "=== 每角色段数 ===",
    ]
    for r, n in report["totals"]["perRoleCounts"].items():
        lines.append(f"  {r:<14} {n:>4}")
    # 抽样展示 alpha 分布
    lines.append("")
    lines.append("=== 抽样 alpha 统计 ===")
    shown = 0
    for r, v in report["perRole"].items():
        for n, e in v.items():
            st = e.get("alpha_stats") or {}
            if shown < 6 and st.get("ok"):
                lines.append(
                    f"  {r}/{n}: {e.get('width')}x{e.get('height')} {e.get('duration')}s "
                    f"transparent={st['transparent_ratio']} opaque={st['opaque_ratio']} "
                    f"min={st['alpha_min']} real_alpha={st['real_alpha']}"
                )
                shown += 1
    if report["anomalies"]:
        lines.append("")
        lines.append(f"=== 异常明细（前 40 / 共 {len(report['anomalies'])}）===")
        for a in report["anomalies"][:40]:
            lines.append(f"  {a}")
    out_file.with_suffix(".txt").write_text("\n".join(lines), encoding="utf-8")


if __name__ == "__main__":
    main()
