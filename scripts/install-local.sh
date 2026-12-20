#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
target="${HOME:?}/.agents/skills/skill-design-system"

if [[ ! -f "$root/SKILL.md" ]]; then
  echo "В каталоге навыка нет SKILL.md." >&2
  exit 1
fi

mkdir -p "$(dirname "$target")"
if [[ "$root" -ef "$target" ]]; then
  echo "Навык уже подключён."
  exit 0
fi
if [[ -e "$target" || -L "$target" ]]; then
  echo "Путь $target уже занят. Существующая установка сохранена." >&2
  exit 1
fi

ln -sn "$root" "$target"
echo "Навык подключён в $target."
