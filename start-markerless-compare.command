#!/bin/zsh
set -e

cd "$(dirname "$0")"

PORT="${1:-4174}"
URL="http://127.0.0.1:${PORT}/markerless.html"

open_compare_browser() {
  if [ -d "/Applications/Google Chrome.app" ]; then
    open -a "Google Chrome" "${URL}"
  elif [ -d "/Applications/Safari.app" ]; then
    open -a "Safari" "${URL}"
  else
    open "${URL}"
  fi
}

if lsof -PiTCP:"${PORT}" -sTCP:LISTEN -t >/dev/null 2>&1; then
  echo "剣道卒研ローカルサーバーは既に起動しています。"
  echo "Opening ${URL}"
  open_compare_browser
  exit 0
fi

echo "Starting 剣道卒研 マーカーレス画像処理比較ツール on ${URL}"
echo "Keep this Terminal window open while using the analyzer."
open_compare_browser

PORT="${PORT}" HOST="127.0.0.1" python3 serve-kendo.py
