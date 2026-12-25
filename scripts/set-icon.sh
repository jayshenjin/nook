#!/bin/bash
# ============================================================
# Nook 图标一键替换
#
# 用法:
#   ./scripts/set-icon.sh                      # 用 ~/Desktop/N.png
#   ./scripts/set-icon.sh /path/to/other.png   # 用指定图片
#
# 流程（macOS 规范 + Dock 缓存规避，缺一不可）:
#   1. 复用系统图标(Finder)的 alpha 轮廓作圆角遮罩 -> 实体 824/1024，四周留 100px
#   2. 生成 iconset 全尺寸 + iconutil 打包 icns
#   3. 同步到应用包 4 处（含运行时实际读取的 app/assets/icon.png）
#   4. ad-hoc 重新签名
#   5. 重写 Dock 固定项书签快照（否则 Dock 显示旧图标）
#   6. 重启应用
# ============================================================
set -euo pipefail

SRC="${1:-$HOME/Desktop/N.png}"
APP="/Applications/Nook.app"
RES="$APP/Contents/Resources"
RUNTIME_ASSETS="$RES/app/assets"
PROJ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ASSETS="$PROJ/assets"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist")"
APP_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleName' "$APP/Contents/Info.plist" 2>/dev/null || echo Nook)"

echo "▸ 源图     : $SRC"
echo "▸ 应用     : $APP ($BUNDLE_ID)"
echo "▸ 临时目录 : $WORK"

[ -f "$SRC" ] || { echo "✗ 源图不存在: $SRC"; exit 1; }

# ---------- 1+2. 生成 1024 母版与 iconset ----------
echo "▸ 生成图标（系统同款圆角）..."
/usr/bin/env python3 - "$SRC" "$ASSETS" "$WORK" <<'PYEOF'
import sys, os, subprocess
from PIL import Image

src_path, assets, work = sys.argv[1], sys.argv[2], sys.argv[3]
CANVAS, BODY = 1024, 824
PAD = (CANVAS - BODY) // 2

def system_mask():
    """从系统图标提取 Apple 原版圆角轮廓。优先使用已缓存的遮罩。"""
    cache = os.path.join(assets, '.squircle-824.png')
    if os.path.exists(cache):
        return Image.open(cache)
    # 首次运行：从 Finder 的 icns 解析
    import glob, tempfile
    icns = '/System/Library/CoreServices/Finder.app/Contents/Resources/Finder.icns'
    if not os.path.exists(icns):
        cands = glob.glob('/System/Library/CoreServices/Finder.app/Contents/Resources/*.icns')
        icns = cands[0] if cands else None
    if not icns:
        raise SystemExit('✗ 找不到系统 Finder 图标，无法提取圆角轮廓')
    icout = os.path.join(work, 'ref.iconset')
    subprocess.run(['iconutil', '-c', 'iconset', icns, '-o', icout], check=True)
    ref = os.path.join(icout, 'icon_128x128@2x.png')
    if not os.path.exists(ref):
        ref = sorted(glob.glob(os.path.join(icout, '*.png')))[-1]
    alpha = Image.open(ref).convert('RGBA').split()[3]
    bb = alpha.point(lambda v: 255 if v >= 128 else 0).getbbox()
    mask = alpha.crop(bb).resize((BODY, BODY), Image.LANCZOS)
    mask.save(cache)
    print('  · 已从系统图标提取圆角遮罩并缓存')
    return mask

mask = system_mask()
src = Image.open(src_path).convert('RGB').resize((BODY, BODY), Image.LANCZOS)
body = src.convert('RGBA')
body.putalpha(mask)

canvas = Image.new('RGBA', (CANVAS, CANVAS), (0, 0, 0, 0))
canvas.paste(body, (PAD, PAD), body)
canvas.save(os.path.join(assets, 'icon.png'))

iconset = os.path.join(assets, 'icon.iconset')
os.makedirs(iconset, exist_ok=True)
for px, name in [(16,'icon_16x16.png'),(32,'icon_16x16@2x.png'),(32,'icon_32x32.png'),
                 (64,'icon_32x32@2x.png'),(128,'icon_128x128.png'),(256,'icon_128x128@2x.png'),
                 (256,'icon_256x256.png'),(512,'icon_256x256@2x.png'),(512,'icon_512x512.png'),
                 (1024,'icon_512x512@2x.png')]:
    canvas.resize((px, px), Image.LANCZOS).save(os.path.join(iconset, name))

subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', os.path.join(assets, 'icon.icns')], check=True)
print('  · icon.png / icon.icns / iconset 已生成')
PYEOF

# ---------- 3. 同步到应用包 ----------
echo "▸ 同步到应用包（4 处）..."
cp "$ASSETS/icon.icns" "$RES/icon.icns"
cp "$ASSETS/icon.icns" "$RES/electron.icns"
cp "$ASSETS/icon.png"  "$RES/icon.png"
mkdir -p "$RUNTIME_ASSETS"
cp "$ASSETS/icon.png"  "$RUNTIME_ASSETS/icon.png"
touch "$APP"

# ---------- 4. 重新签名 ----------
echo "▸ 重新签名..."
codesign --force --deep --sign - "$APP" 2>&1 | sed 's/^/  /'
if codesign --verify --deep --strict "$APP" 2>/dev/null; then
  echo "  · 签名校验通过"
else
  echo "  ✗ 签名校验失败"; exit 1
fi

# ---------- 5. 重写 Dock 书签快照 ----------
echo "▸ 更新 Dock 图标缓存..."

cat > "$WORK/mkbook.swift" <<'SWIFT'
import Foundation
let path = CommandLine.arguments[1]
let out  = CommandLine.arguments[2]
let url  = URL(fileURLWithPath: path)
do {
    let data = try url.bookmarkData(options: .suitableForBookmarkFile,
                                    includingResourceValuesForKeys: nil,
                                    relativeTo: nil)
    FileManager.default.createFile(atPath: out, contents: data)
} catch {
    print("error: \(error)"); exit(1)
}
SWIFT
swiftc -O "$WORK/mkbook.swift" -o "$WORK/mkbook" 2>/dev/null
"$WORK/mkbook" "$APP" "$WORK/nook.bookmark"

/usr/bin/env python3 - "$APP" "$BUNDLE_ID" "$APP_NAME" "$WORK" <<'PYEOF'
import plistlib, sys, os, uuid, shutil, subprocess

app, bundle_id, app_name, work = sys.argv[1:5]
src = os.path.expanduser('~/Library/Preferences/com.apple.dock.plist')
shutil.copy2(src, os.path.join(work, 'com.apple.dock.plist.bak'))

with open(os.path.join(work, 'nook.bookmark'), 'rb') as f:
    book = f.read()

xml = os.path.join(work, 'dock_in.xml')
subprocess.run(['plutil', '-convert', 'xml1', '-o', xml, src], check=True)
with open(xml, 'rb') as f:
    d = plistlib.load(f)

hit = False
for a in d.get('persistent-apps', []):
    td = a.get('tile-data', {})
    if td.get('bundle-identifier') == bundle_id or td.get('file-label') == app_name:
        td['book'] = book
        a['GUID'] = 3_000_000 + uuid.uuid4().int % 999_999
        hit = True

if not hit:
    print('  · Dock 中没有固定项，跳过（首次拖入 Dock 时会自动读取新图标）')
    sys.exit(0)

out = os.path.join(work, 'dock_out.plist')
with open(out, 'wb') as f:
    plistlib.dump(d, f, fmt=plistlib.FMT_BINARY)
subprocess.run(['defaults', 'import', 'com.apple.dock', out], check=True)
print('  · 书签快照已重写')
PYEOF

killall Dock 2>/dev/null || true

# ---------- 6. 重启应用 ----------
echo "▸ 重启应用..."
pkill -f "$APP/Contents/MacOS/Electron" 2>/dev/null || true
sleep 2
open -a "$APP"
sleep 4

if pgrep -f "$APP/Contents/MacOS/Electron" >/dev/null; then
  echo "  · 已启动"
else
  echo "  ✗ 启动失败"
fi

echo ""
echo "✓ 完成。图标已同步到:"
echo "    $ASSETS/icon.png | icon.icns"
echo "    $RES/icon.icns | electron.icns | icon.png"
echo "    $RUNTIME_ASSETS/icon.png"
