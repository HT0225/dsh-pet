"""在安装包里定位 NSIS 相关结构：扩大扫描范围 + 打印 NullsoftInst 附近字节。

NSIS 不同版本（含 Unicode / 大版本）firstheader 可能不在文件真正末尾，
或有 CRT 尾部数据。这里按「从后往前找 0xDEADBEEF」并额外搜 common 签名。
"""
import struct
import sys
from pathlib import Path

SIG = struct.pack("<I", 0xDEADBEEF)


def main():
    path = Path(sys.argv[1])
    out = Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    logf = open(out / "scan.log", "w", encoding="utf-8")

    def log(m):
        logf.write(m + "\n")
        logf.flush()

    data = path.read_bytes()
    size = len(data)
    log(f"size={size}")

    # 1) 全文件搜索 0xDEADBEEF（只保留最后 12 个）
    hits = []
    start = 0
    while len(hits) < 50:
        i = data.find(SIG, start)
        if i < 0:
            break
        hits.append(i)
        start = i + 1
    log(f"0xDEADBEEF 命中 {len(hits)} 处（最多记录 50）")
    for h in hits[-12:]:
        tail_dist = size - h
        log(f"  @0x{h:x}  距文件尾 {tail_dist} 字节")

    # 2) 打印每条命中位置附近的 40 个 DWORD，观察结构
    for h in hits[-6:]:
        words = struct.unpack_from("<10I", data, h)
        log(f"  @0x{h:x} 前10个DWORD: {[hex(w) for w in words]}")

    # 3) NullsoftInst 字符串位置
    ns = data.find(b"NullsoftInst")
    log(f"NullsoftInst @0x{ns:x}" if ns >= 0 else "NullsoftInst 未找到")
    if ns >= 0:
        chunk = data[max(0, ns - 64) : ns + 512]
        log("  附近 hexdump:")
        for off in range(0, len(chunk), 16):
            row = chunk[off : off + 16]
            hexs = " ".join(f"{b:02x}" for b in row)
            text = "".join(chr(b) if 32 <= b < 127 else "." for b in row)
            log(f"    {max(0, ns - 64) + off:08x}  {hexs:<47}  {text}")

    # 4) 判断是否 7z SFX：7z 头里的下一个头偏移
    log("\n=== 尾部 64 字节 ===")
    log(data[-64:].hex())
    logf.close()


if __name__ == "__main__":
    main()
