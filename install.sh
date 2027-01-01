#!/bin/sh
# poise installer — no clone needed.
#
#   curl -fsSL https://raw.githubusercontent.com/gcuder/poise/main/install.sh | sh
#
# Copies the poise skill into each agent's skills directory:
#   ~/.claude/skills/poise                  Claude Code and OpenCode
#   $CODEX_HOME/skills/poise                Codex   (default ~/.codex)
#   $PI_CODING_AGENT_DIR/skills/poise       Pi      (default ~/.pi/agent)
#
# Run it again to update. Only those three `poise` directories are replaced.
#
#   POISE_REF=v2.0.0 sh install.sh          install a tag or branch (default main)
#   POISE_SRC=/path/to/checkout sh install.sh   install from a local checkout
#   sh install.sh --uninstall               remove the three directories

set -eu

REPO="gcuder/poise"
REF="${POISE_REF:-main}"
CLAUDE_DEST="$HOME/.claude/skills/poise"
CODEX_DEST="${CODEX_HOME:-$HOME/.codex}/skills/poise"
PI_DEST="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/skills/poise"

if [ "${1:-}" = "--uninstall" ]; then
  for dest in "$CLAUDE_DEST" "$CODEX_DEST" "$PI_DEST"; do
    [ -d "$dest" ] && rm -r "$dest" && echo "removed $dest"
  done
  exit 0
fi

WORK=""
cleanup() { [ -n "$WORK" ] && [ -d "$WORK" ] && rm -r "$WORK"; return 0; }
trap cleanup EXIT

if [ -n "${POISE_SRC:-}" ]; then
  SRC="$POISE_SRC/poise"
else
  command -v curl >/dev/null 2>&1 || { echo "poise: curl is required." >&2; exit 1; }
  command -v tar >/dev/null 2>&1 || { echo "poise: tar is required." >&2; exit 1; }
  WORK="$(mktemp -d)"
  echo "Downloading poise ($REF)..."
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" | tar -xz -C "$WORK"
  SRC="$(find "$WORK" -mindepth 2 -maxdepth 2 -type d -name poise | head -n 1)"
fi

if [ ! -f "$SRC/SKILL.md" ]; then
  echo "poise: no skill found at '$SRC'. Nothing was installed." >&2
  exit 1
fi

for dest in "$CLAUDE_DEST" "$CODEX_DEST" "$PI_DEST"; do
  mkdir -p "$(dirname "$dest")"
  # Copy beside the old install, then swap, so a failed copy leaves it intact.
  new="$dest.new.$$"
  cp -R "$SRC" "$new"
  [ -d "$dest" ] && rm -r "$dest"
  mv "$new" "$dest"
  echo "installed $dest"
done

VERSION="$(sed -n 's/^version: *"\{0,1\}\([0-9][^"]*\)"\{0,1\} *$/\1/p' "$SRC/SKILL.md" | head -n 1)"
echo ""
echo "poise ${VERSION:-} is installed for Claude Code, OpenCode, Codex and Pi."
echo "Restart Codex, run /reload in Pi, then say \"generate harness\" in a repository."
command -v python3 >/dev/null 2>&1 || echo "Note: the harness needs Python 3.10+ on PATH."
