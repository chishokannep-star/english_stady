#!/bin/sh
# 公開のたびにアプリの版（APP_VER）を変える。アプリは public/version.json を見て「新しい版があります」を出す。
# git の pre-commit フックから呼ぶ（.git/hooks/pre-commit に `sh scripts/bump-version.sh` と書く）。
cd "$(git rev-parse --show-toplevel)" || exit 0
V=$(TZ=Asia/Tokyo date +%Y%m%d-%H%M%S)
sed -i.bak "s/^const APP_VER='[^']*';/const APP_VER='$V';/" public/index.html && rm -f public/index.html.bak
printf '{"v":"%s"}\n' "$V" > public/version.json
git add public/index.html public/version.json
