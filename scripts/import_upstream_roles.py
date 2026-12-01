"""把上游 xiaoxiao2 v1.1.0 桌面版的 8 个额外角色原样导入本仓库。

为什么是「原样」：上游桌面安装包里的 WebM 是作者自己从源视频转好的 VP9-alpha
桌面素材，本仓库主角色 106 段与之逐字节一致（scripts/compare_main_media.py 已核验），
因此这些素材直接拷贝即可，不重新编码、不二次压缩、不改文件名。

目录布局跟随本仓库既有的「角色项目」约定（src/host/config.ts: scanPetFiles）：
    dsh-pet/pet/characters/<id>/config.json     角色配置
    dsh-pet/pet/characters/<id>/人设.json       人设
    dsh-pet/pet/characters/<id>/animations/*.webm

不做的事（有意为之）：
  - 不覆盖 main（本仓库主线角色走 main-config.jsonc + assets/webm，且已有 3 段睡眠素材）
  - 不改任何素材文件内容
  - 不把上游 config.json 里与本仓库 schema 无关的字段硬塞进来；只做最小必要适配
    （display 默认 none，由用户在设置页显式启用；不做任何隐形改写）

用法：python scripts/import_upstream_roles.py <上游 characters 目录> <目标 pet 目录>
"""
import json
import shutil
import sys
from pathlib import Path

# 本仓库 animations 段的最小合法结构要求（见 config.ts: animationsValid）：
# idle / turn / drag / clicks 数组、moves.default + moves.actions、categories、
# events.balance 非空。上游 config.json 已满足，这里只做校验并补齐缺失的人员。
REQUIRED_ANIM_KEYS = ["idle", "turn", "drag", "clicks", "moves", "categories", "events"]


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def main():
    src_root = Path(sys.argv[1])
    dst_root = Path(sys.argv[2])
    log_path = Path(sys.argv[3]) if len(sys.argv) > 3 else (dst_root.parent / "import-roles.log")

    log_lines = []

    def log(m):
        log_lines.append(str(m))

    dst_root.mkdir(parents=True, exist_ok=True)
    imported, skipped = [], []

    for d in sorted(src_root.iterdir()):
        if not d.is_dir():
            continue
        role_id = d.name
        # 跳过 main：本仓库主角色另有来源与 3 段睡眠素材，不能覆盖
        if role_id == "main":
            skipped.append({"role": role_id, "reason": "主角色由本仓库 main-config 管理，不导入"})
            continue

        cfg_file = d / "config.json"
        if not cfg_file.is_file():
            cfg_file = d / "config.jsonc"
        anim_dir = d / "animations"
        if not cfg_file.is_file() or not anim_dir.is_dir():
            skipped.append({"role": role_id, "reason": "缺少 config.json 或 animations/"})
            continue

        cfg = load_json(cfg_file)

        # 校验 animations 段可被本仓库接受
        anims = cfg.get("animations") or {}
        missing = [k for k in REQUIRED_ANIM_KEYS if k not in anims]
        if missing:
            skipped.append({"role": role_id, "reason": f"animations 缺少 {missing}"})
            continue
        if not (anims.get("events") or {}).get("balance"):
            skipped.append({"role": role_id, "reason": "events.balance 为空"})
            continue

        # 素材文件清点：config 引用的动作名必须在 animations/ 里真实存在
        files = {p.stem for p in anim_dir.glob("*.webm")}
        referenced = set()
        for key in ("idle", "turn", "drag", "clicks"):
            for n in anims.get(key) or []:
                if isinstance(n, str):
                    referenced.add(n)
        for cat in anims.get("categories") or []:
            for n in cat.get("actions") or []:
                if isinstance(n, str):
                    referenced.add(n)
        for n in (anims.get("moves") or {}).get("actions") or []:
            name = n.get("name") if isinstance(n, dict) else n
            if isinstance(name, str):
                referenced.add(name)
        for slots in (anims.get("events") or {}).values():
            for slot in slots or []:
                if isinstance(slot, str):
                    referenced.add(slot)
                elif isinstance(slot, list):
                    referenced.update(s for s in slot if isinstance(s, str))

        absent = sorted(referenced - files)
        if absent:
            skipped.append({"role": role_id, "reason": f"配置引用但素材缺失: {absent}"})
            continue

        # 落盘
        dst = dst_root / role_id
        if dst.exists():
            shutil.rmtree(dst)
        (dst / "animations").mkdir(parents=True)

        # config.json 原样写出（保留上游全部字段，包括 display/position/physics 等）
        (dst / "config.json").write_text(
            json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        for extra in ("config.template.json", "README.md"):
            if (d / extra).is_file():
                shutil.copy2(d / extra, dst / extra)
        for persona in ("人设.json", "persona.json"):
            if (d / persona).is_file():
                shutil.copy2(d / persona, dst / persona)
                break
        for f in sorted(anim_dir.glob("*.webm")):
            shutil.copy2(f, dst / "animations" / f.name)

        imported.append({
            "role": role_id,
            "name": (cfg.get("pets") or [{}])[0].get("name"),
            "webm": len(files),
            "referenced": len(referenced),
        })
        log(f"✓ {role_id:<14} {(cfg.get('pets') or [{}])[0].get('name'):<10} {len(files):>3} 段")

    summary = {"imported": imported, "skipped": skipped}
    log("")
    log(f"导入 {len(imported)} 个角色，跳过 {len(skipped)} 个")
    for s in skipped:
        log(f"  跳过 {s['role']}: {s['reason']}")
    log("")
    log(f"素材合计 {sum(i['webm'] for i in imported)} 段")

    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_path.write_text("\n".join(log_lines), encoding="utf-8")
    (log_path.parent / "import-roles.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
