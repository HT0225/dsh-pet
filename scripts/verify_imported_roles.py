"""入库后的最终校验：确认导入仓库的素材与上游逐字节一致、且 alpha 通道完好。

三重核对：
  1. 字节一致：仓库里的每个 webm 与上游源文件 SHA256 相同（证明「原样照搬、未改动」）
  2. 完整性：仓库文件数 == 上游该角色 webm 数，且配置引用的动作全部有素材
  3. alpha：抽样若干段用 libvpx-vp9 解码，确认透明通道真实存在

结果写 JSON + 文本摘要。
"""
import hashlib
import json
import random
import subprocess
import sys
from pathlib import Path

BIN = Path(
    r"C:\Users\hp\AppData\Local\Microsoft\WinGet\Packages"
    r"\Gyan.FFmpeg.Essentials_Microsoft.Winget.Source_8wekyb3d8bbwe"
    r"\ffmpeg-8.1.1-essentials_build\bin"
)
FFMPEG = BIN / "ffmpeg.exe"


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def alpha_ok(path: Path, tmp: Path) -> dict:
    r = subprocess.run(
        [str(FFMPEG), "-v", "error", "-c:v", "libvpx-vp9", "-ss", "0.5", "-i", str(path),
         "-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "-y", str(tmp)],
        capture_output=True,
    )
    if r.returncode != 0 or not tmp.exists():
        return {"ok": False}
    data = tmp.read_bytes()
    if len(data) < 4:
        return {"ok": False}
    a = data[3::4]
    n = len(a)
    tr = sum(1 for v in a if v < 16) / n
    op = sum(1 for v in a if v > 240) / n
    return {"ok": True, "transparent_ratio": round(tr, 4), "opaque_ratio": round(op, 4),
            "real_alpha": tr > 0.02 and op > 0.02}


def main():
    upstream_chars = Path(sys.argv[1])
    repo_chars = Path(sys.argv[2])
    catalog_file = Path(sys.argv[3])
    out = Path(sys.argv[4])
    tmp = out.parent / "_alpha_probe.rgba"

    catalog = {c["id"]: c for c in json.loads(catalog_file.read_text(encoding="utf-8"))}

    report = {"roles": {}, "problems": [], "totals": {}}
    all_files = 0
    identical = 0

    for d in sorted(repo_chars.iterdir()):
        if not d.is_dir():
            continue
        rid = d.name
        src_anim = upstream_chars / rid / "animations"
        dst_anim = d / "animations"
        if not dst_anim.is_dir():
            report["problems"].append({"role": rid, "kind": "no_animations_dir"})
            continue

        src_files = {p.name: p for p in src_anim.glob("*.webm")} if src_anim.is_dir() else {}
        dst_files = {p.name: p for p in dst_anim.glob("*.webm")}

        missing = sorted(set(src_files) - set(dst_files))
        extra = sorted(set(dst_files) - set(src_files))
        differ = []
        for name in sorted(set(src_files) & set(dst_files)):
            if sha256(src_files[name]) != sha256(dst_files[name]):
                differ.append(name)

        all_files += len(dst_files)
        identical += len(set(src_files) & set(dst_files)) - len(differ)

        if missing:
            report["problems"].append({"role": rid, "kind": "missing_files", "files": missing})
        if extra:
            report["problems"].append({"role": rid, "kind": "extra_files", "files": extra})
        if differ:
            report["problems"].append({"role": rid, "kind": "content_changed", "files": differ})

        # 配置引用的动作是否都有素材
        cfg_path = d / "config.json"
        cfg = json.loads(cfg_path.read_text(encoding="utf-8-sig")) if cfg_path.is_file() else {}
        anims = cfg.get("animations") or {}
        referenced = set()
        for k in ("idle", "turn", "drag", "clicks"):
            referenced.update(x for x in (anims.get(k) or []) if isinstance(x, str))
        for cat in anims.get("categories") or []:
            referenced.update(x for x in (cat.get("actions") or []) if isinstance(x, str))
        for x in (anims.get("moves") or {}).get("actions") or []:
            nm = x.get("name") if isinstance(x, dict) else x
            if isinstance(nm, str):
                referenced.add(nm)
        for slots in (anims.get("events") or {}).values():
            for s in slots or []:
                if isinstance(s, str):
                    referenced.add(s)
                elif isinstance(s, list):
                    referenced.update(y for y in s if isinstance(y, str))
        stems = {p.stem for p in dst_files.values()}
        absent = sorted(referenced - stems)
        if absent:
            report["problems"].append({"role": rid, "kind": "referenced_but_absent", "names": absent})

        report["roles"][rid] = {
            "name": (cfg.get("pets") or [{}])[0].get("name"),
            "webm": len(dst_files),
            "upstream_webm": len(src_files),
            "byte_identical": len(set(src_files) & set(dst_files)) - len(differ),
            "missing": missing,
            "extra": extra,
            "changed": differ,
            "referenced_actions": len(referenced),
            "unreferenced_files": sorted(stems - referenced),
        }

    # alpha 抽样：每角色随机 2 段
    random.seed(20261117)
    samples = {}
    for d in sorted(repo_chars.iterdir()):
        if not d.is_dir():
            continue
        files = sorted((d / "animations").glob("*.webm"))
        if not files:
            continue
        pick = random.sample(files, min(2, len(files)))
        samples[d.name] = {p.stem: alpha_ok(p, tmp) for p in pick}
    report["alpha_samples"] = samples
    for rid, s in samples.items():
        for name, st in s.items():
            if not st.get("ok") or not st.get("real_alpha"):
                report["problems"].append({"role": rid, "kind": "alpha_bad", "name": name, "stats": st})

    report["totals"] = {
        "roles": len(report["roles"]),
        "files": all_files,
        "byte_identical": identical,
        "problems": len(report["problems"]),
    }

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    if tmp.exists():
        tmp.unlink()

    lines = [
        f"角色数            {report['totals']['roles']}",
        f"素材总段数        {report['totals']['files']}",
        f"与上游字节一致    {report['totals']['byte_identical']}",
        f"问题数            {report['totals']['problems']}",
        "",
        "=== 逐角色 ===",
    ]
    for rid, r in report["roles"].items():
        lines.append(
            f"  {rid:<14} {str(r['name']):<8} 素材{r['webm']:>3} 上游{r['upstream_webm']:>3} "
            f"一致{r['byte_identical']:>3} 引用{r['referenced_actions']:>3} 未引用{len(r['unreferenced_files'])}"
        )
    lines.append("")
    lines.append("=== alpha 抽样 ===")
    for rid, s in samples.items():
        for name, st in s.items():
            lines.append(f"  {rid}/{name}: {st}")
    if report["problems"]:
        lines.append("")
        lines.append("=== 问题明细 ===")
        for p in report["problems"]:
            lines.append(f"  {p}")
    else:
        lines.append("")
        lines.append("✓ 无问题：全部素材与上游逐字节一致，引用无缺失，alpha 抽样正常")
    out.with_suffix(".txt").write_text("\n".join(lines), encoding="utf-8")


if __name__ == "__main__":
    main()
