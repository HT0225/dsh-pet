"""比对三处主角色素材：上游 engine、上游 characters\\main、我们仓库现有 assets\\webm。

输出逐文件 SHA256 对照，回答三个问题：
  1. 上游两处副本是否字节一致（决定入库取哪一份）
  2. 我们仓库现有 106 段与上游是否一致（决定要不要替换）
  3. 上游有而我们没有 / 我们有而上游没有的动作名
"""
import hashlib
import json
import sys
from pathlib import Path


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def index(dir_path: Path, recursive=False):
    if not dir_path.is_dir():
        return {}
    it = dir_path.rglob("*.webm") if recursive else dir_path.glob("*.webm")
    return {p.stem: (p, sha256(p), p.stat().st_size) for p in it}


def main():
    upstream_engine = Path(sys.argv[1])
    upstream_chars = Path(sys.argv[2])
    ours = Path(sys.argv[3])
    out = Path(sys.argv[4])

    a = index(upstream_engine)
    b = index(upstream_chars)
    c = index(ours)

    report = {
        "counts": {"upstream_engine": len(a), "upstream_characters_main": len(b), "ours": len(c)},
        "upstream_two_copies_identical": [],   # 同名字节相同
        "upstream_two_copies_differ": [],      # 同名但字节不同
        "same_as_ours": [],
        "differ_from_ours": [],
        "only_upstream": [],
        "only_ours": [],
    }

    for name in sorted(set(a) & set(b)):
        if a[name][1] == b[name][1]:
            report["upstream_two_copies_identical"].append(name)
        else:
            report["upstream_two_copies_differ"].append(
                {"name": name, "engine": a[name][1], "characters": b[name][1],
                 "engine_size": a[name][2], "characters_size": b[name][2]}
            )

    for name in sorted(set(a) | set(c)):
        in_a, in_c = name in a, name in c
        if in_a and in_c:
            if a[name][1] == c[name][1]:
                report["same_as_ours"].append(name)
            else:
                report["differ_from_ours"].append(
                    {"name": name, "upstream_size": a[name][2], "ours_size": c[name][2]}
                )
        elif in_a:
            report["only_upstream"].append(name)
        else:
            report["only_ours"].append(name)

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    lines = [
        f"上游 engine            : {len(a)} 段",
        f"上游 characters\\main   : {len(b)} 段",
        f"我们仓库 assets\\webm   : {len(c)} 段",
        "",
        f"上游两份副本 字节一致   : {len(report['upstream_two_copies_identical'])}",
        f"上游两份副本 字节不同   : {len(report['upstream_two_copies_differ'])}",
        "",
        f"与我们完全一致          : {len(report['same_as_ours'])}",
        f"与我们不同（同名）      : {len(report['differ_from_ours'])}",
        f"只在上游有              : {len(report['only_upstream'])}",
        f"只在我们有              : {len(report['only_ours'])}",
    ]
    if report["only_upstream"]:
        lines.append("")
        lines.append("=== 只在上游有 ===")
        lines.extend(f"  {n}" for n in report["only_upstream"])
    if report["only_ours"]:
        lines.append("")
        lines.append("=== 只在我们有 ===")
        lines.extend(f"  {n}" for n in report["only_ours"])
    if report["differ_from_ours"]:
        lines.append("")
        lines.append("=== 同名但内容不同（前 20）===")
        for d in report["differ_from_ours"][:20]:
            lines.append(f"  {d['name']}: 上游 {d['upstream_size']} vs 我们 {d['ours_size']}")
    out.with_suffix(".txt").write_text("\n".join(lines), encoding="utf-8")


if __name__ == "__main__":
    main()
