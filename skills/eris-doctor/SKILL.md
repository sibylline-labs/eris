---
name: eris-doctor
description: Audit recent Claude usage, quota burn, prompts, and project engineering setup locally (no account or Linear required) and install durable guardrails for both agent and user. Use when the user asks to run eris doctor, hits Claude quota limits fast, wants to audit prompts or token spend, sees Claude looping or breaking working features, or wants to set up a lint-first verification and tooling harness.
---

# Eris Doctor — Quota, Prompt & Engineering Harness Checkup

Run a local, zero-account checkup on how the user and their Claude sessions spend quota, where Claude loops or breaks working features, and how to set up durable guardrails for both the agent and the user.

**Operating posture:**
- **Read only the compact digest in Step 1** rather than raw `.jsonl` transcripts, so the checkup itself stays tiny on quota.
- **Stay 100% local.** No account, no Linear workspace, and no data upload is required.
- **Write for a phone screen.** Many users run this over Claude Desktop mobile remote control — use short headings, bold numbers, plain everyday English (translate technical terms immediately), and compact bullets instead of wide tables.
- **Confirm once before editing files.** Present all proposed changes together in Step 3 and wait for a single yes/no before modifying `~/.claude/settings.json`, `CLAUDE.md`, project configs, or hooks.

## Step 1 — Gather the compact usage and project digest

Run the first command below that works on this machine. Note: `eris doctor` exits `1` when checks fail while still printing the full JSON on stdout — treat exit `0` or `1` with valid JSON on stdout as success.

```sh
if command -v eris >/dev/null 2>&1; then
  eris doctor --usage --output json || true
elif command -v bunx >/dev/null 2>&1; then
  bunx @sibylline-labs/eris@latest doctor --usage --output json || true
else
  python3 - <<'PY'
import glob, json, os, re, time
home = os.path.expanduser("~")
cdir = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(home, ".claude")
cutoff = time.time() - 14 * 86400
files = {}
def scan(root):
    if not os.path.isdir(root): return
    for p in glob.glob(os.path.join(root, "*", "*.jsonl")):
        try:
            st = os.stat(p)
            if st.st_size > 0 and st.st_mtime >= cutoff:
                sid = os.path.basename(p)[:-6]
                if sid not in files or st.st_mtime > files[sid][1]:
                    files[sid] = (p, st.st_mtime, os.path.basename(os.path.dirname(p)))
        except OSError: pass
scan(os.path.join(cdir, "projects"))
for base in [os.path.join(home, "Library", "Application Support", "Claude"), os.path.join(home, ".config", "Claude")]:
    for pr in glob.glob(os.path.join(base, "local-agent-mode-sessions", "*", "*", "*", ".claude", "projects")):
        scan(pr)

CORR = re.compile(r"\b(still broken|still not working|doesn't work|didn't work|not working|try again|undo|revert|you broke|that's wrong|no,\s*i meant|still failing|same error|fix that|fix it)\b", re.I)
SECRET = re.compile(r"(sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{16,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{16,})")
SKIP_DIRS = {"node_modules", ".git", "dist", "build", ".next", ".venv", "venv", "target", "vendor", ".turbo", "coverage"}
SRC_EXTS = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".rs", ".go", ".cs", ".gd", ".swift", ".java", ".cpp", ".c")
def tier(m):
    ml = m.lower()
    if any(k in ml for k in ("opus", "fable", "ultra")): return "heavy", 5.0
    if "haiku" in ml: return "light", 0.25
    return "balanced", 1.0

def inspect_proj(path):
    if not path or not os.path.isdir(path):
        return {"has_claude_md": False, "claude_md_lines": 0, "has_git": False, "has_linter": False, "has_typecheck": False, "has_verify_script": False, "largest_source_file": None, "largest_source_lines": 0}
    has_cmd = False; cmd_lines = 0
    for c in ("CLAUDE.md", "AGENTS.md", os.path.join(".claude", "CLAUDE.md")):
        fp = os.path.join(path, c)
        if os.path.isfile(fp):
            has_cmd = True
            try: cmd_lines = sum(1 for _ in open(fp, encoding="utf-8", errors="ignore"))
            except OSError: pass
            break
    has_git = os.path.exists(os.path.join(path, ".git"))
    has_lint = any(os.path.exists(os.path.join(path, f)) for f in ("biome.json", "biome.jsonc", "oxlint.json", ".oxlintrc.json", "eslint.config.js", "eslint.config.mjs", "eslint.config.ts", ".eslintrc.json", ".eslintrc.js", "ruff.toml", ".ruff.toml", "sgconfig.yml"))
    has_tc = any(os.path.exists(os.path.join(path, f)) for f in ("tsconfig.json", "pyrightconfig.json", "mypy.ini", "Cargo.toml", "go.mod"))
    has_verify = os.path.isfile(os.path.join(path, "Makefile"))
    pkg = os.path.join(path, "package.json")
    if os.path.isfile(pkg):
        try:
            sc = (json.load(open(pkg)).get("scripts") or {})
            if any(k in sc for k in ("check", "verify", "lint", "typecheck", "test")): has_verify = True
        except Exception: pass
    pyp = os.path.join(path, "pyproject.toml")
    if os.path.isfile(pyp):
        try:
            txt = open(pyp, encoding="utf-8", errors="ignore").read()
            if "[tool.ruff]" in txt: has_lint = True
            if any(k in txt for k in ("[tool.mypy]", "[tool.pyright]", "[tool.ty]")): has_tc = True
            if "[tool.pytest" in txt: has_verify = True
        except OSError: pass
    big_f, big_l, seen = None, 0, 0
    for root, dirs, fnames in os.walk(path):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".")]
        for fn in fnames:
            if not fn.endswith(SRC_EXTS): continue
            seen += 1
            if seen > 150: break
            fp = os.path.join(root, fn)
            try:
                lc = sum(1 for _ in open(fp, encoding="utf-8", errors="ignore"))
                if lc > big_l: big_l, big_f = lc, os.path.relpath(fp, path)
            except OSError: pass
        if seen > 150: break
    return {"has_claude_md": has_cmd, "claude_md_lines": cmd_lines, "has_git": has_git, "has_linter": has_lint, "has_typecheck": has_tc, "has_verify_script": has_verify, "largest_source_file": big_f, "largest_source_lines": big_l}

sessions, models, projs = [], {}, {}
tot_q = tot_turns = tot_hp = heavy_q = heavy_routine = fast_turns = marathons = mar_q = compactions = cold_w = cold_q = big_tr = tr_err = tr_tot = thrash_s = corr_tot = rc_s = 0
baselines = []

for sid, (path, mtime, hint) in sorted(files.items(), key=lambda x: -x[1][1])[:300]:
    turns, seen_tu, edits, samples = {}, set(), {}, []
    cwd = None; comp = hp = corr = tr = te = big = 0; rc = False; seq = 0
    try:
        with open(path, encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if len(line) < 2: continue
                try: d = json.loads(line)
                except Exception: continue
                t = d.get("type")
                if not cwd and isinstance(d.get("cwd"), str) and d["cwd"]: cwd = d["cwd"]
                if t == "bridge-session": rc = True
                elif t == "system" and d.get("subtype") == "compact_boundary": comp += 1
                elif t == "user" and not d.get("isMeta"):
                    c = (d.get("message") or {}).get("content")
                    txt = None
                    if isinstance(c, str): txt = c
                    elif isinstance(c, list):
                        has_tr = False; parts = []
                        for b in c:
                            if not isinstance(b, dict): continue
                            if b.get("type") == "tool_result":
                                has_tr = True; tr += 1
                                if b.get("is_error"): te += 1
                                bc = b.get("content")
                                blen = len(bc) if isinstance(bc, str) else len(json.dumps(bc)) if isinstance(bc, list) else 0
                                if blen >= 12000: big += 1
                            elif b.get("type") == "text" and isinstance(b.get("text"), str): parts.append(b["text"])
                        if not has_tr and parts: txt = " ".join(parts)
                    if txt:
                        clean = re.sub(r"\s+", " ", txt).strip()
                        if len(clean) >= 4 and not clean.startswith(("<command-", "<local-command-", "<system-")):
                            hp += 1
                            if CORR.search(clean): corr += 1
                            if len(samples) < 3:
                                samples.append(SECRET.sub("[redacted]", clean)[:220])
                elif t == "assistant":
                    msg = d.get("message") or {}
                    m = msg.get("model"); u = msg.get("usage"); mid = msg.get("id") or f"a{seq}"
                    if isinstance(m, str) and m != "<synthetic>" and isinstance(u, dict):
                        if mid not in turns: seq += 1; turns[mid] = [seq, m, u]
                        elif (u.get("output_tokens") or 0) >= (turns[mid][2].get("output_tokens") or 0): turns[mid][2] = u
                    for b in (msg.get("content") or []) if isinstance(msg.get("content"), list) else []:
                        if isinstance(b, dict) and b.get("type") == "tool_use":
                            tid = b.get("id")
                            if tid and tid in seen_tu: continue
                            if tid: seen_tu.add(tid)
                            if b.get("name") in ("Edit", "Write", "MultiEdit"):
                                fp = (b.get("input") or {}).get("file_path")
                                if isinstance(fp, str): edits[fp] = edits.get(fp, 0) + 1
    except OSError: continue
    if not turns: continue
    ordered = sorted(turns.values(), key=lambda x: x[0])
    sq = peak = base = scold = scold_q = sheavy = sfast = 0
    for idx, (_, m, u) in enumerate(ordered):
        tr_name, mult = tier(m)
        fast = u.get("speed") == "fast"
        if fast: mult *= 2.0; sfast += 1; fast_turns += 1
        inp = max(0, u.get("input_tokens") or 0)
        cc = max(0, u.get("cache_creation_input_tokens") or 0)
        cr = max(0, u.get("cache_read_input_tokens") or 0)
        out = max(0, u.get("output_tokens") or 0)
        c1h = max(0, (u.get("cache_creation") or {}).get("ephemeral_1h_input_tokens") or 0)
        c5m = max(0, (u.get("cache_creation") or {}).get("ephemeral_5m_input_tokens") or max(0, cc - c1h))
        wcc = (c5m * 1.25 + c1h * 2.0) if (c1h or c5m) else cc * 1.25
        q = (inp + wcc + cr * 0.1 + out * 5.0) * mult / 1000.0
        ctx = inp + cc + cr
        sq += q; peak = max(peak, ctx)
        if idx == 0: base = ctx
        if idx > 0 and cc >= 15000: scold += 1; scold_q += (wcc * mult / 1000.0)
        if tr_name == "heavy":
            sheavy += 1; heavy_q += q
            if out < 600: heavy_routine += 1
        mb = models.setdefault(m, {"model": m, "tier": tr_name, "turns": 0, "quota_units": 0.0, "fast_turns": 0})
        mb["turns"] += 1; mb["quota_units"] += q
        if fast: mb["fast_turns"] += 1
    max_e, tfile = (0, None)
    for fp, cnt in edits.items():
        if cnt > max_e: max_e, tfile = cnt, os.path.basename(fp)
    tot_q += sq; tot_turns += len(ordered); tot_hp += hp; compactions += comp; cold_w += scold; cold_q += scold_q
    big_tr += big; tr_err += te; tr_tot += tr; corr_tot += corr
    if rc: rc_s += 1
    if base: baselines.append(base)
    if len(ordered) >= 30 or comp >= 1 or (peak - base) >= 80000 or (peak >= 150000 and len(ordered) >= 10):
        marathons += 1; mar_q += sq
    if max_e >= 5 or (corr >= 3 and hp >= 4): thrash_s += 1
    pname = os.path.basename(cwd) if cwd else hint
    pkey = cwd or pname
    pa = projs.setdefault(pkey, {"name": pname, "path": cwd, "sessions": 0, "quota_units": 0.0})
    pa["sessions"] += 1; pa["quota_units"] += sq
    sessions.append({"project": pname, "project_path": cwd, "turns": len(ordered), "human_prompts": hp, "quota_units": round(sq, 1), "peak_context": peak, "baseline_context": base, "compactions": comp, "cold_cache_writes": scold, "heavy_turns": sheavy, "fast_turns": sfast, "max_same_file_edits": max_e, "thrashed_file": tfile, "correction_prompts": corr, "remote_control": rc, "sample_prompts": samples})

def pct(a, b): return round((a / b) * 100, 1) if b > 0 else 0.0
for s in sessions: s["share_pct"] = pct(s["quota_units"], tot_q)
for m in models.values(): m["quota_units"] = round(m["quota_units"], 1); m["share_pct"] = pct(m["quota_units"], tot_q)
top_projects = []
for pa in sorted(projs.values(), key=lambda x: -x["quota_units"])[:5]:
    top_projects.append({"name": pa["name"], "path": pa["path"], "sessions": pa["sessions"], "quota_share_pct": pct(pa["quota_units"], tot_q), **inspect_proj(pa["path"])})
sp = os.path.join(cdir, "settings.json")
try: cfg = json.load(open(sp))
except Exception: cfg = {}
mcps = set()
for mp in [sp, os.path.join(home, ".claude.json"), os.path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")]:
    try: mcps.update((json.load(open(mp)).get("mcpServers") or {}).keys())
    except Exception: pass
baselines.sort()
print(json.dumps({"usage": {"days": 14, "sessions_scanned": len(sessions), "total_turns": tot_turns, "total_human_prompts": tot_hp, "heavy_share_pct": pct(heavy_q, tot_q), "heavy_routine_turns": heavy_routine, "fast_turns": fast_turns, "marathon_sessions": marathons, "marathon_share_pct": pct(mar_q, tot_q), "total_compactions": compactions, "cold_cache_writes": cold_w, "cold_cache_share_pct": pct(cold_q, tot_q), "median_baseline_context": baselines[len(baselines)//2] if baselines else 0, "oversized_tool_results": big_tr, "tool_errors": tr_err, "tool_results": tr_tot, "thrash_sessions": thrash_s, "correction_prompts": corr_tot, "remote_control_sessions": rc_s, "settings": {"path": sp, "default_model": cfg.get("model"), "effort_level": cfg.get("effortLevel"), "always_thinking": bool(cfg.get("alwaysThinkingEnabled")), "mcp_server_count": len(mcps), "has_session_guard_hook": "eris-doctor-guard" in json.dumps(cfg.get("hooks") or {})}, "models": sorted(models.values(), key=lambda x: -x["quota_units"])[:5], "top_sessions": sorted(sessions, key=lambda x: -x["quota_units"])[:5], "top_projects": top_projects}}, indent=2))
PY
fi
```

Completion criterion: you have a parsed `usage` JSON object (from `eris doctor` or the fallback) covering the last 14 days, including `models`, `top_sessions`, `top_projects`, and `settings`.

## Step 2 — Deliver a phone-friendly diagnosis

Read the compact JSON from Step 1 and present a tight, jargon-free report:

1. **Headline (2 lines):** chats and turns analyzed over the last 14 days, plus the **#1 reason** quota is draining (with the real percentage from their data).
2. **Your Top 3 Leaks** (ordered by actual impact — omit checks that passed cleanly):
   - **Model overkill** (Opus / Fable / Ultra or fast mode on routine tweaks): heavy models spend ~5× more quota per turn, turning hours of quota into minutes on small edits.
   - **Marathon chats (not starting fresh):** every small follow-up inside a 100k-token chat re-reads the entire history from the top.
   - **Cache rebuilds after idle breaks:** especially common on mobile remote control — pausing 5–60 minutes in a large chat pays full cache rebuild on the next message.
   - **Retry / thrash loops:** editing the same file 5+ times or sending repeated "still broken / try again" messages instead of pausing to diagnose.
   - **Project harness & context gaps:** missing `CLAUDE.md`, missing git/lint/typecheck/verify loop, giant 800+ line monolith files, or unused MCP servers taxing every turn.
3. **2–3 Real Prompt Rewrites:** pick up to 3 excerpts from `top_sessions[].sample_prompts` that are vague, bundled ("do A, B, C, and D"), or retry-heavy, and show **What you typed** → **What saves quota & works first try**.

Completion criterion: every finding cites a concrete number from the Step 1 JSON and skips passing checks.

## Step 3 — Propose guardrails for both agent and user (ask once)

**Branch — Engineering & tooling harness:** whenever `top_projects` has a code repository missing git, a linter, a type checker, or a single verify script, or has a monolith file (`largest_source_lines >= 800`), or had retry/thrash loops, or the user asks to strengthen their dev setup, load [references/agentic-harness.md](references/agentic-harness.md) before drafting your proposals (if you loaded this skill from a URL instead of a local folder, fetch `https://raw.githubusercontent.com/sibylline-labs/eris/main/skills/eris-doctor/references/agentic-harness.md`).

Present only the reversible upgrades that match their findings and ask **one** yes/no confirmation (*"Want me to set these up now? Everything stays local and easy to undo."*):

1. **Right-size Claude's default model & effort** (when heavy model / high effort / always-thinking drove burn):
   - Back up `~/.claude/settings.json` to `~/.claude/settings.json.bak-eris-doctor`, then set `"model": "sonnet"` and `"effortLevel": "medium"` (and set `"alwaysThinkingEnabled": false` if enabled).
   - Explain plainly: Sonnet handles ~85% of day-to-day building for a fraction of the quota; switch up to Opus/Fable for hard architecture or stuck bugs, then switch back.

2. **Add or tighten project `CLAUDE.md`** for the top active project (`top_projects[0].path` or `cwd`, keeping it concise at <100 lines):
   - Inspect only the project root (top-level files + `package.json` / `pyproject.toml` / `README.md` / engine config) and write:
     - **Project map (5–10 lines):** what the app/game is, where core files live, and the single command to check/build/run it.
     - **Agent guardrails:** share a 3-bullet plan before multi-file changes; run the project's single verify command before saying "fixed"; preserve unrelated working features; keep command output short (`| tail -n 40`); remind the user to switch down from Opus/Fable on quick tweaks; write a 10-line `HANDOFF.md` and prompt a fresh chat (`read HANDOFF.md`) when finishing a feature or approaching ~25 turns.

3. **Project lint-first & tooling upgrades** (from `references/agentic-harness.md`, when that branch fired):
   - Propose the top 2–3 highest-leverage mechanical upgrades in plain English (e.g. fast linter + strict typecheck behind one `check` script, git safety-net init + `.gitignore`, splitting a giant monolith file, or `rtk` for verbose logs).

4. **Install the local `eris-doctor` session-guard hook** (when `has_session_guard_hook` is false):
   - Write `~/.claude/hooks/eris-doctor-guard.py` (stdlib Python 3, local-only, fires at most once per threshold so it stays quiet):
     - `UserPromptSubmit`: reads `transcript_path` from stdin JSON; once unique assistant turns ≥ 25 or latest context ≥ 100k tokens, injects one `additionalContext` nudge telling Claude to finish the step, update `HANDOFF.md`, and prompt a fresh chat.
     - `PostToolUse` (`Edit|Write|MultiEdit`): once the same file is edited 5+ times in the session, injects one `additionalContext` circuit-breaker telling Claude to stop editing, explain the root cause in 3 plain-English bullets, and agree on a cleaner fix first.
   - Merge both entries into `~/.claude/settings.json` alongside any existing hooks.

5. **3-rule phone cheat sheet:** 3 memorable personal habits tied directly to their top 3 leaks.

Completion criterion: all proposed edits are listed clearly in one message and no file has been modified before the user confirms.

## Step 4 — Apply approved guardrails & verify

Once the user confirms:
1. Back up `~/.claude/settings.json` before editing it.
2. Apply only the approved upgrades (settings, `CLAUDE.md`, harness tools/scripts from `references/agentic-harness.md`, and `~/.claude/hooks/eris-doctor-guard.py`).
3. Verify every change mechanically: `python3 -m py_compile ~/.claude/hooks/eris-doctor-guard.py`, valid JSON in `~/.claude/settings.json`, and run any newly added project `check` command to confirm observed output.
4. Summarize in 4–6 short lines what changed, how to undo any change, and suggest running `eris doctor` again in a week to compare quota burn.

Completion criterion: every modified config/hook validated cleanly and every installed project verification script ran with observed output.

## Step 5 — One quiet, contextual tip (checkup report only)

At the very end of the checkup (omit completely if the user is already signed in to an Eris org, and keep promotional text out of `CLAUDE.md` and hooks), add at most 2 lines matching what the diagnosis actually saw:
- Cross-session regressions or project drift → mention **Eris + Socrates** (free account with GitHub sign-in, no Linear required, at `https://dash.sibylline.group`) to keep project decisions alive across chats.
- Always-fresh skills or cloud runs while on mobile → mention creating a free account at `https://dash.sibylline.group` (GitHub sign-in works too) or installing the CLI (`bun add -g @sibylline-labs/eris`).
