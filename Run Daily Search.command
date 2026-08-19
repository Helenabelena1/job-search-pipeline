#!/bin/bash
cd "$(dirname "$0")"

if ! command -v node &> /dev/null; then
  echo "Node.js is not installed."
  echo "Install it with:  brew install node"
  echo ""
  echo "Press any key to close..."
  read -n 1
  exit 1
fi

node daily_search.mjs

echo ""
echo "Press any key to close this window..."
read -n 1
