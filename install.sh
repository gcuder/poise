#!/bin/sh
# poise installer — no clone needed.
#
#   npx poise-harness@latest
#
# runs this file from the npm package of the newest release, and downloads nothing more.
# Without Node.js, download this file from the tag of a release and run it:
#
#   curl -fsSLO https://raw.githubusercontent.com/gcuder/poise/2.3.0/install.sh
#   sh install.sh
#
# It then installs the release it was downloaded from (RELEASE below), never a moving
# branch, unless you name one with POISE_REF.
#
# Installs the `poise` command (~/.local/bin/poise, its files in ~/.local/share/poise)
# and copies the poise skill into each agent's skills directory:
#   ~/.claude/skills/poise                  Claude Code and OpenCode
#   $CODEX_HOME/skills/poise                Codex   (default ~/.codex)
#   $PI_CODING_AGENT_DIR/skills/poise       Pi      (default ~/.pi/agent)
#
# Run the npx line again to update. Nothing but those `poise` files is replaced. If ~/.local/bin
# is not on your PATH, one line in your shell's profile adds it.
#
#   POISE_REF=main sh install.sh           install another tag, or a branch (default: RELEASE)
#   POISE_SRC=/path/to/checkout sh install.sh   install from a local checkout (npx does this)
#   POISE_NO_PROFILE=1 sh install.sh        leave the shell's profile alone
#   sh install.sh --command                 only the command, without the skill
#   sh install.sh --command --if-newer      the same, unless this version or a newer one is there
#   sh install.sh --uninstall               remove the command and the three directories

set -eu

REPO="gcuder/poise"
# The release this file belongs to. A test keeps it at the version in poise/SKILL.md.
RELEASE="2.3.0"
REF="${POISE_REF:-$RELEASE}"
CLAUDE_DEST="$HOME/.claude/skills/poise"
CODEX_DEST="${CODEX_HOME:-$HOME/.codex}/skills/poise"
PI_DEST="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/skills/poise"
BIN="$HOME/.local/bin"
SHARE="$HOME/.local/share/poise"

# The command of this name is ours, and not another program's.
ours() { grep -q poise_dashboard "$BIN/poise" 2>/dev/null; }

if [ "${1:-}" = "--uninstall" ]; then
  for dest in "$CLAUDE_DEST" "$CODEX_DEST" "$PI_DEST"; do
    [ -d "$dest" ] && rm -r "$dest" && echo "removed $dest"
  done
  ours && rm "$BIN/poise" && echo "removed $BIN/poise"
  [ -d "$SHARE" ] && rm -r "$SHARE" && echo "removed $SHARE"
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
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" -o "$WORK/poise.tar.gz" || {
    echo "poise: '$REF' could not be downloaded from github.com/$REPO. Nothing was installed." >&2; exit 1; }
  tar -xzf "$WORK/poise.tar.gz" -C "$WORK"
  SRC="$(find "$WORK" -mindepth 2 -maxdepth 2 -type d -name poise | head -n 1)"
fi

if [ ! -f "$SRC/SKILL.md" ]; then
  echo "poise: no skill found at '$SRC'. Nothing was installed." >&2
  exit 1
fi

on_path() { case ":$PATH:" in *":$BIN:"*) return 0 ;; *) return 1 ;; esac; }

# Puts ~/.local/bin on the PATH of new terminals. Sets PROFILE to the file it is in.
add_to_path() {
  PROFILE=""
  [ -z "${POISE_NO_PROFILE:-}" ] || return 0
  case "${SHELL:-}" in
    */zsh) PROFILE="${ZDOTDIR:-$HOME}/.zshrc" ;;
    */bash) PROFILE="$HOME/.bashrc"; [ "$(uname)" = Darwin ] && PROFILE="$HOME/.bash_profile" ;;
    *) return 0 ;;
  esac
  grep -q '# added by poise$' "$PROFILE" 2>/dev/null && return 0
  printf '\nexport PATH="$HOME/.local/bin:$PATH" # added by poise\n' >> "$PROFILE" || PROFILE=""
}

# An older poise has no command to install. Sets HINT to what to say about it.
HINT=""
install_command() {
  from="$(dirname "$SRC")/dashboard/poise_dashboard"
  [ -d "$from" ] || return 0
  if [ -e "$BIN/poise" ] && ! ours; then
    HINT="$BIN/poise belongs to another program, so the poise command was not installed."
    return 0
  fi
  mkdir -p "$BIN" "$(dirname "$SHARE")"
  new="$SHARE.new.$$"
  mkdir "$new"
  cp -R "$from" "$new/poise_dashboard"
  # Started by its file, so that nothing in the current folder is imported.
  printf 'import sys\n\nfrom poise_dashboard.__main__ import main\n\nsys.exit(main())\n' > "$new/run.py"
  cat > "$BIN/poise.new.$$" <<'LAUNCHER'
#!/bin/sh
# Starts poise_dashboard with the first Python that is new enough. Written by poise's install.sh.
for python in python3 python3.14 python3.13 python3.12 python3.11 python3.10; do
  if "$python" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
    exec "$python" "$HOME/.local/share/poise/run.py" "$@"
  fi
done
echo "poise: Python 3.10 or newer is needed. Get it from https://www.python.org/downloads/" >&2
exit 1
LAUNCHER
  chmod +x "$BIN/poise.new.$$"
  if [ -d "$SHARE" ]; then rm -r "$SHARE"; fi
  mv "$new" "$SHARE"
  mv -f "$BIN/poise.new.$$" "$BIN/poise"
  echo "installed $BIN/poise"
  HINT="Type poise in any folder to open the dashboard."
  if ! on_path; then
    add_to_path
    if [ -n "$PROFILE" ]; then
      HINT="Open a new terminal, then type poise in any folder to open the dashboard. ($BIN was added to your PATH in $PROFILE.)"
    else
      HINT="$BIN is not on your PATH. Add it, then type poise in any folder to open the dashboard."
    fi
  fi
}

# True when the poise command that is installed has this version, or a newer one.
current() {
  mine="$(dirname "$SRC")/dashboard/poise_dashboard/__init__.py"
  ours && [ -f "$mine" ] && [ -f "$SHARE/poise_dashboard/__init__.py" ] || return 1
  number() { sed -n 's/^__version__ = "\(.*\)"$/\1/p' "$1" | head -n 1; }
  awk -v new="$(number "$mine")" -v old="$(number "$SHARE/poise_dashboard/__init__.py")" 'BEGIN {
    n = split(new, a, "."); split(old, b, ".")
    for (i = 1; i <= n; i++) { if (a[i] + 0 > b[i] + 0) exit 1; if (a[i] + 0 < b[i] + 0) exit 0 }
    exit 0 }'
}

if [ "${1:-}" = "--command" ]; then
  # --if-newer: for a hook that runs often. It says nothing when there is nothing to do.
  if [ "${2:-}" = "--if-newer" ] && current; then exit 0; fi
  install_command
  echo "$HINT"
  exit 0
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
install_command

VERSION="$(sed -n 's/^version: *"\{0,1\}\([0-9][^"]*\)"\{0,1\} *$/\1/p' "$SRC/SKILL.md" | head -n 1)"
echo ""
echo "poise ${VERSION:-} is installed for Claude Code, OpenCode, Codex and Pi."
echo "Restart Codex, run /reload in Pi, then say \"generate harness\" in a repository."
[ -z "$HINT" ] || echo "$HINT"
command -v python3 >/dev/null 2>&1 || echo "Note: the harness needs Python 3.10+ on PATH."
