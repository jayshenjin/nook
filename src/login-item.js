// 开机自启：管理 LaunchAgent plist，不依赖 launchctl（沙箱/无权限环境也能读写）
// 沿用旧的 app.nook.plist 文件名，避免和 Electron 官方 API 生成的 plist 重复启动
const fs = require('fs');
const path = require('path');
const os = require('os');

const PLIST_PATH = path.join(os.homedir(), 'Library', 'LaunchAgents', 'app.nook.plist');
const APP_PATH = '/Applications/Nook.app';

function plistXml() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>app.nook</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/bin/open</string>
        <string>-a</string>
        <string>${APP_PATH}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <false/>
</dict>
</plist>
`;
}

function isEnabled() {
  try {
    return fs.existsSync(PLIST_PATH);
  } catch (e) {
    return false;
  }
}

function setEnabled(enabled) {
  try {
    if (enabled) {
      fs.mkdirSync(path.dirname(PLIST_PATH), { recursive: true });
      fs.writeFileSync(PLIST_PATH, plistXml());
    } else if (fs.existsSync(PLIST_PATH)) {
      fs.unlinkSync(PLIST_PATH);
    }
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = { isEnabled, setEnabled, PLIST_PATH, APP_PATH };
