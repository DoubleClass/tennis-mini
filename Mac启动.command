#!/bin/bash
# 双击运行：在本机启动「网球对比」，并用 Safari / 默认浏览器打开。
# 第一次如果提示「无法打开」，在 Finder 里右键 → 打开 → 打开（只需一次）。
cd "$(dirname "$0")"
PORT=8790
if ! command -v python3 >/dev/null 2>&1; then
  osascript -e 'display dialog "需要 python3：打开「终端」运行 xcode-select --install 安装后再双击。" buttons {"好"}'
  exit 1
fi
# 已经开着就直接打开页面
if curl -s -o /dev/null "http://localhost:$PORT/"; then open "http://localhost:$PORT/"; exit 0; fi
echo "网球对比已启动：http://localhost:$PORT/   （关闭这个窗口即退出）"
python3 serve.py $PORT
