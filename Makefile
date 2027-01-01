# poise — installer
#
# `make install` copies poise/ into each agent's skills dir:
#   - ~/.claude/skills/poise/      (Claude Code + OpenCode — OpenCode reads
#                                   .claude/skills/ natively)
#   - $CODEX_HOME/skills/poise/    (Codex; default ~/.codex/skills/)
#   - $PI_CODING_AGENT_DIR/skills/poise/ (Pi; default ~/.pi/agent/skills/)
#
# Codex must be RESTARTED after install or sync — it reloads skill metadata
# on launch only.
#
# It also installs the `poise` command into ~/.local/bin (see install.sh).
#
# No clone? `curl -fsSL https://raw.githubusercontent.com/gcuder/poise/main/install.sh | sh`
# does the same copy. Claude Code can also install poise as a plugin.

.PHONY: install sync install-check uninstall help _copy test dashboard

SKILL_SRC   := $(CURDIR)/poise
CLAUDE_DEST := $(HOME)/.claude/skills/poise
CODEX_HOME  ?= $(HOME)/.codex
CODEX_DEST  := $(CODEX_HOME)/skills/poise
PI_CODING_AGENT_DIR ?= $(HOME)/.pi/agent
PI_DEST     := $(PI_CODING_AGENT_DIR)/skills/poise

# Set FORCE=1 to clobber existing installs / skip confirmation prompts.
FORCE ?=

help:
	@echo "poise installer"
	@echo ""
	@echo "  make install         install for Claude Code, OpenCode, Codex, and Pi"
	@echo "                       (refuses to overwrite unless FORCE=1)"
	@echo "  make sync            re-copy after a git pull; clobbers without prompt"
	@echo "  make install-check   report status of each install dir"
	@echo "  make uninstall       remove the command and all three install dirs (prompts unless FORCE=1)"
	@echo "  make dashboard repo=/path/to/project"
	@echo "                       see your projects in your browser (repo= opens one)"
	@echo "  make test            run generator, adapter, installer and dashboard tests (npm ci first)"
	@echo ""
	@echo "Codex must be restarted after install or sync to reload skill metadata."

install:
	@for dest in "$(CLAUDE_DEST)" "$(CODEX_DEST)" "$(PI_DEST)"; do \
		if [ -e "$$dest" ] && [ -z "$(FORCE)" ]; then \
			echo "ERROR: $$dest already exists."; \
			echo "       Use 'make sync' to update an existing install,"; \
			echo "       or 'make install FORCE=1' to overwrite."; \
			exit 1; \
		fi; \
	done
	@$(MAKE) --no-print-directory _copy
	@echo "✓ Installed to $(CLAUDE_DEST) (Claude Code + OpenCode)"
	@echo "✓ Installed to $(CODEX_DEST) (Codex)"
	@echo "✓ Installed to $(PI_DEST) (Pi)"
	@echo "Run /reload in Pi to pick up the skill."
	@echo ""
	@echo "Restart Codex to pick up the new skill (codex reloads on launch only)."

sync:
	@printf "Source:       %s\n\n" "$(SKILL_SRC)"
	@for entry in "Claude Code + OpenCode|$(CLAUDE_DEST)" "Codex|$(CODEX_DEST)" "Pi|$(PI_DEST)"; do \
		label=$${entry%%|*}; \
		dest=$${entry##*|}; \
		if [ ! -e "$$dest" ]; then \
			printf "%s: installing fresh (no prior install at %s)\n" "$$label" "$$dest"; \
		else \
			diff_out=$$(diff -rq "$(SKILL_SRC)" "$$dest" 2>/dev/null); \
			if [ -z "$$diff_out" ]; then \
				printf "%s: already in sync\n" "$$label"; \
			else \
				printf "%s: changes to apply:\n" "$$label"; \
				echo "$$diff_out" | sed 's/^/  /'; \
			fi; \
		fi; \
	done
	@$(MAKE) --no-print-directory _copy
	@printf "\n✓ Synced to %s\n" "$(CLAUDE_DEST)"
	@printf "✓ Synced to %s\n" "$(CODEX_DEST)"
	@printf "✓ Synced to %s\n\n" "$(PI_DEST)"
	@echo "Run /reload in Pi to pick up the changes."
	@echo "Restart Codex to pick up the changes (codex reloads on launch only)."

install-check:
	@printf "Source:       %s\n\n" "$(SKILL_SRC)"
	@for entry in "Claude Code + OpenCode|$(CLAUDE_DEST)" "Codex|$(CODEX_DEST)" "Pi|$(PI_DEST)"; do \
		label=$${entry%%|*}; \
		dest=$${entry##*|}; \
		printf "%s\n  %s\n" "$$label" "$$dest"; \
		if [ ! -e "$$dest" ]; then \
			printf "  status: missing\n\n"; \
			continue; \
		fi; \
		diff_out=$$(diff -rq "$(SKILL_SRC)" "$$dest" 2>/dev/null); \
		if [ -z "$$diff_out" ]; then \
			printf "  status: in sync\n\n"; \
		else \
			printf "  status: drifted\n"; \
			echo "$$diff_out" | sed 's/^/    /'; \
			printf "\n"; \
		fi; \
	done

uninstall:
	@if [ -z "$(FORCE)" ]; then \
		printf "Remove the poise command, %s, %s and %s? [y/N] " "$(CLAUDE_DEST)" "$(CODEX_DEST)" "$(PI_DEST)"; \
		read ans; \
		case "$$ans" in \
			y|Y|yes|YES) ;; \
			*) echo "Aborted."; exit 1 ;; \
		esac; \
	fi
	@CODEX_HOME="$(CODEX_HOME)" PI_CODING_AGENT_DIR="$(PI_CODING_AGENT_DIR)" sh install.sh --uninstall

# Internal: replace each dest with a fresh copy of the source. Scoped to the
# `poise/` subdir of each skills/ dir — never touches anything else.
_copy:
	@mkdir -p "$$(dirname "$(CLAUDE_DEST)")" "$$(dirname "$(CODEX_DEST)")" "$$(dirname "$(PI_DEST)")"
	@rm -rf "$(CLAUDE_DEST)" "$(CODEX_DEST)" "$(PI_DEST)"
	@find "$(SKILL_SRC)" -name __pycache__ -type d -prune -exec rm -rf {} +
	@cp -R "$(SKILL_SRC)" "$(CLAUDE_DEST)"
	@cp -R "$(SKILL_SRC)" "$(CODEX_DEST)"
	@cp -R "$(SKILL_SRC)" "$(PI_DEST)"
	@POISE_SRC="$(CURDIR)" sh install.sh --command

# The project to open. Without one, the dashboard shows all projects it knows.
repo ?=

dashboard:
	@PYTHONPATH="$(CURDIR)/dashboard" python3 -m poise_dashboard "$(repo)"

test:
	@npm test
