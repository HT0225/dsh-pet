"""从上游 NSIS 安装包提取桌面素材——已由 7-Zip 方案取代，保留文件仅作方法记录。

## 为什么最终没有用「自己解析 NSIS」

小小桌宠 v1.1.0 的 Windows 安装包是 NSIS 3 Unicode + LZMA 固实压缩。本机实测结构：

    0x0000c7fc  EF BE AD DE           flags（0xDEADBEEF 魔数）
    0x0000c800  4E 75 6C 6C 73 6F 66 74 49 6E 73 74   "NullsoftInst" 标记
    0x0000c80c  B0 19 01 00           length_of_header = 0x119b0 (72112)
    0x0000c810  ...                   后续字段受 flags 位影响，位置不固定

虽然能定位到标记，但 flags = 0x8000005d 的位含义受 NSIS 版本影响（SOLID / LZMA / NO_CRC
等组合不同），头部压缩流的起始偏移需要试错，且固实流要求「头部+数据」连续解压。
自己重写解析器的成本与风险（解错位置 → 素材静默损坏）都不划算。

## 实际采用的方案（推荐）

本机已装 7-Zip 26.02，它内置 NSIS 解析器，直接可用：

    "D:\\7-Zip\\7z.exe" l  <安装包>                                   # 列清单
    "D:\\7-Zip\\7z.exe" x  <安装包> -o<输出目录> -y                    # 解包

用 7-Zip 解出的内容里：
    resources/engine/assets/webm/*.webm          主角色 106 段
    resources/characters/<id>/animations/*.webm  其余 8 角色 197 段

本仓库主角色 106 段与其中 engine 的 106 段**逐字节一致**（见 compare_main_media.py），
说明这些就是作者自己转好的桌面素材，可直接原样使用。

## 注意：为什么不能直接用 android 源包的 mp4

android 源包（xiaoxiao2-android-v0.4.8-source.zip）里是 `.mp4`，采用
「RGB 打包 + 红通道当 alpha mask」的安卓格式。桌面端 Chromium 需要真正的
VP9-alpha WebM，改后缀会得到黑底不透明素材。提取桌面素材必须用桌面安装包。

## 相关脚本

    scripts/fetch-xiaoxiao-setup.mjs     下载桌面安装包并校验 SHA256
    scripts/fetch-xiaoxiao-assets.mjs    下载 android 源包（取 catalog.json 权威清单）
    scripts/import_upstream_roles.py     把 8 个角色原样导入本仓库
    scripts/verify_imported_roles.py     入库后逐字节 + alpha 校验
"""

if __name__ == "__main__":
    print(__doc__)
