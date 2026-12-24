<div align="center">

[简体中文](README.md) | **English**

# Better Task Controls

**Pause running AI tasks, finish them gracefully, and pick up where they left off**

![Version](https://img.shields.io/badge/version-1.0.0-4f46e5?style=flat-square)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-0.3.0--rc.2-0ea5e9?style=flat-square)](#installation)
[![Platform](https://img.shields.io/badge/platform-Windows%20Desktop-64748b?style=flat-square)](#installation)
[![Language](https://img.shields.io/badge/language-English%20%7C%20%E4%B8%AD%E6%96%87-16a34a?style=flat-square)](README.md)

</div>

---

**Better Task Controls** is a local plugin for DeepSeek Harness (DSH). It turns the stop button at the bottom-right of the composer into a complete set of task controls: pause, resume, finish gracefully, and force stop. It also coordinates local subagents, continues a task from a checkpoint, and tracks tokens and estimated cost for every turn.

The goal isn't just to "stop faster" — it's to let a task **wind down cleanly**. Graceful finish lets the current step complete first, then asks the AI to judge which outcomes the user wanted to keep and which are only temporary side effects that would interfere with normal use of the device, and tries to restore the latter. It also leaves a temporary configuration memo that belongs only to the current conversation.

![Running composer: the pause button and task menu arrow at the bottom right](docs/images/01-composer.png)

## Features

| Feature | Details |
| --- | --- |
| **Pause / Resume** | Hold output and new tool dispatch at any step, then resume the same turn from the pause point without resending the task |
| **Finish gracefully** | Wait for the current reply and any started tools, block original-task tool calls that have not been dispatched, and have the AI review and address temporary system side effects before ending |
| **Force stop** | Request an immediate stop of the current turn while keeping completed changes and queued user messages |
| **Linked subagents** | Pause or resume the main task and all local subagents together in one click; you can also end the subagents only, after a second confirmation |
| **Continue from checkpoint** | After a task is interrupted, start a new request from saved progress; tool calls are never replayed automatically |
| **Continue cleanup only** | When cleanup was interrupted, resume only the unfinished cleanup without restarting the original task |
| **Temporary configuration memo** | Remember temporary system configuration used or changed during the task, recalled implicitly only for the original conversation on resume or reload |
| **Token / cost breakdown** | View uncached input, cache hits, cache writes, output, reasoning tokens, and estimated cost by main task, subagent, and model |
| **Low-balance protection** | When the balance is below a reserve, choose Finish gracefully or Warn only |
| **Per-turn spending limit** | When the estimated limit is reached, choose Finish gracefully, Pause task, or Warn only |
| **Inactivity alert** | Show a notice above the composer after a period without progress; never stops the task automatically |
| **Dedicated settings window** | Open from the plugin page, task menu, or Settings → Task controls; reminders, memos, balance, and limits are configured in one place |

## Core flow: graceful finish

After you click **Finish gracefully**, the plugin does not hard-stop the task immediately. Instead, it:

1. Waits for the current reply and any already-started tools to finish naturally.
2. Blocks original-task tool calls that have not been dispatched yet.
3. Privately injects a cleanup instruction, moving the AI into a cleanup phase.
4. Has the AI judge and handle each temporary system side effect, calling tools to verify where necessary.
5. Ends normally after a short summary; queued messages are kept and are not automatically carried into the next turn.

The cleanup instruction is **visible to the model but not shown in the chat transcript**; it can be seen in session logs and traces.

### How does the AI decide whether to restore a change?

| Change | Handling |
| --- | --- |
| Settings or results the user explicitly asked to keep or modify | **Keep** — e.g. a gateway or proxy the user asked to change permanently |
| System changes made only for debugging, testing, verification, or working around a problem that are no longer needed and would affect normal device use | **Try to restore** — e.g. an unrequested temporary gateway, proxy, DNS setting, port, service, or background process |
| Files, directories, code, docs, data, project dependencies, and task results | **Keep** — do not delete or roll back |
| Original value, ownership, impact on normal use, or update conflicts are unclear | **Leave as is and explain** — for the user to handle |

The model checks actual tool results and restores a change only when the original value, current value, and ownership are clear; after restoring, it verifies with an independent read-only check. **A successful tool call does not prove that a system setting has been restored; verify important configuration yourself.**

### Cleanup outcomes

- **Cleanup complete**: a full cleanup text reply was received and the turn ended normally.
- **Cleanup incomplete**: cleanup was cancelled, failed, truncated, ended without a complete text reply, or ran out of balance.
- A recoverable incomplete cleanup offers **Continue cleanup only**; the original task is not restarted.
- The UI shows how many cleanup tool calls succeeded and failed, but never claims that a restore is "verified".

![Task menu: Pause task, Finish gracefully, Force stop, and more task controls](docs/images/02-task-menu.png)

## Temporary configuration memo

After cleanup completes, the plugin extracts the **"Temporary configuration memo"** section from the full cleanup reply. It saves the temporary system configuration used or changed by this task, temporary values, original and restored values, whether each item was restored or kept, the services or ports involved, and what may need to be set again the next time a similar task is run.

- **Original conversation only**: saved by conversation ID. Only the same conversation that produced the memo loads it implicitly when it resumes or reloads; new and other conversations do not.
- **Stored locally**: in `storages/better-task-control.json` under the DSH user data directory, not in the project directory.
- **Manageable**: open **View cleanup memo** from the task menu or above the composer. Deleting a local memo requires a second confirmation, and saving and loading can be turned off in Settings.
- **Default retention**: memos older than 30 days or beyond the 500 most recent records are not loaded automatically; the file size limit is 8 MiB (configurable; set to 0 to remove it).
- **Privacy**: common credentials, sensitive URLs, and likely secret lines are filtered, but not every secret can be detected; turn memos off in sensitive environments.
- Deleting a local memo does not delete chat history, session logs, loaded content, or backups.

## Continue from checkpoint

When the previous task aborted, was interrupted unexpectedly, hit the output limit, or failed to generate, **Continue from checkpoint** appears above the composer:

- Starts a new request from the saved conversation, resuming from the interruption point; this may incur charges.
- Does not automatically replay completed actions or tool calls; verify the results first for file writes, commits, deployments, and the like.
- For an ordinary text reply that was not fully saved after a failed generation, at most the final 800 UTF-16 code units are attached.
- Continuation is temporarily blocked while there is a draft, attachment, queued message, unanswered question, or pending approval.
- If what was interrupted was cleanup, the entry is **Continue cleanup only**, and the original task is not restarted.

## Tokens, cost, and automatic protection

Click **Turn · Tokens · Estimated cost** above the composer to see:

- Usage details at the main-task, local-subagent, and model level;
- Uncached input, cache hits, cache writes, output, and reasoning tokens within output;
- A fresh count for each turn; continuing from a checkpoint starts a new turn;
- DSH's final usage is preferred when available, with estimates shown while generating; missing prices are marked "Cost unknown";
- Pricing by model route and request start time, with built-in reference prices and custom per-model rates.

### Low-balance protection and per-turn spending limit

| Protection | Default | Action when triggered |
| --- | --- | --- |
| **Low-balance protection** | Off; prefilled reserve of ¥1.00 / $0.15 | When the balance is low: **Finish gracefully** or **Warn only** |
| **Per-turn spending limit** | Off; prefilled at 5 units of the billing currency | At the limit: **Finish gracefully**, **Pause task**, or **Warn only** |

Low-balance checks cover only the currently signed-in DeepSeek account or official API routes. A failed or timed-out check, no valid wallet, or an unsupported route will not trigger an exit. Warn-only mode does not pause the task, block tools, or interrupt subagents.

Costs are estimates, and actual spending can exceed the configured limit: in-flight requests, concurrent steps, delayed billing, and cleanup itself can all add cost. A reserve does not freeze funds.

![Dedicated settings window: reminders, cleanup memos, low-balance protection, and the per-turn spending limit](docs/images/07-settings.png)

## Installation

For **Windows Desktop DeepSeek Harness 0.3.0-rc.2**; offline-validated in the task loop, with Chinese and English support.

1. Download and unzip the ZIP from Releases, keep the whole `dsh-better-task-control` folder, and make sure it contains `package.json`, `index.js`, and `cordis.patch.yml`.
2. After old tasks have ended, disable the old version on the DSH plugin page so that two plugins with the same name do not run at the same time. You can back up the old directory before upgrading.
3. In DSH, open **Plugins → Add plugin**, select the extracted `dsh-better-task-control` folder, and enable it. DSH links this local directory, so keep it in place.
4. Open **Settings → Task controls**, or go to **Task control settings** from the task menu. Token and cost estimates are always available; low-balance protection and the per-turn spending limit are off by default and can be enabled as needed.

> Disabling the plugin requests an interruption of a paused or finishing turn; disabling does not clear settings or memos. Take care of any tasks you want to keep before upgrading or disabling.

## Where to find things

| I want to | Open |
| --- | --- |
| Pause / resume | Left half of the split button at the bottom-right of the composer |
| Finish gracefully / Force stop | Split-button arrow → task menu |
| Pause together / Resume together | Subagent link bar above the composer |
| View cleanup memo | Task menu; also available above the composer while idle |
| Adjust reminders, memos, and spending protection | Task menu → Task control settings; plugin page; or Settings → Task controls |
| View tokens / cost | "Turn · Tokens · Estimated cost" above the composer |
| Continue from checkpoint / Continue cleanup only | Notice bar above the composer |

New messages sent during cleanup go into the queue; you can edit them there, then click **Confirm and send**. That button only releases the existing queue and does not duplicate or resubmit messages. DSH's send-while-busy behavior setting decides what Enter does by default; Ctrl+Enter (⌘+Enter on macOS) uses the other path.

## Privacy and limits

- Settings and memos are stored in the local DSH data directory; only the DSH owner can read or change settings.
- Settings file: `storages/better-task-control.settings.json`; memo file: `storages/better-task-control.json`.
- Graceful finish relies on model judgment and tool execution. **The plugin has no complete pre-change snapshot of the system and cannot guarantee restoring every temporary change.**
- Force stop does not automatically roll back completed changes, nor automatically close separate background processes.
- Pausing does not freeze external processes that have already started or remote inference.
- Balance and billing data may be delayed, so automatic budget actions cannot guarantee that cleanup finishes before the balance runs out or the limit is reached.
- The inactivity alert defaults to 2 minutes and can be set to 1–60 minutes; it only shows a notice and never stops the task automatically. Long compilations may also trigger it; dismiss it manually.

## Advanced configuration

The settings window is normally all you need. To adjust the currency, pricing, memo retention, or check interval, edit `cordis.patch.yml` in the plugin directory after tasks have ended, keep the existing indentation, and reload:

```yaml
- insert:
    - id: local-better-task-control
      name: 'dsh-better-task-control'
      config:
        memoryEnabled: true
        quietMinutes: 2
        memory:
          maxAgeDays: 30
          maxRecords: 500
          maxBytes: 8388608
        usage:
          currency: CNY
          budget: 0
          budgetAction: finish
          rates: []
        balance:
          enabled: false
          action: finish
          reserveCNY: 1
          reserveUSD: 0.15
          intervalSeconds: 30
```

- `balance.action` accepts `finish` (Finish gracefully) and `warn` (Warn only); `balance.intervalSeconds` can be set to an integer from 10 to 600.
- `usage.budget` of 0 means the installed default limit is off; a positive value enables it. `usage.budgetAction` accepts `finish`, `pause`, and `warn`; `usage.currency` accepts `CNY` or `USD`.
- Custom model rates can be placed in `usage.rates`, for example:

```yaml
rates:
  - provider: local
    model: sample
    input: 1
    cacheRead: 0.2
    cacheWrite: 1
    output: 5
```

- Switches, thresholds, and actions saved in the settings window override the installation defaults here. Let tasks finish before reloading after a change.

## Project structure

```text
dsh-better-task-control/
├─ index.js              # Plugin entry: task controls, cleanup flow, host wiring
├─ controls.js           # Pause/resume, cleanup, and force-stop state machine
├─ checkpoint.js         # Continue from checkpoint and cleanup-only continuation
├─ memory.js             # Per-conversation temporary configuration memos
├─ monitor.js            # Inactivity alerts and waiting detection
├─ usage.js              # Token/cost estimates and per-model pricing
├─ balance.js            # Low-balance checks and automatic actions
├─ settings.js           # Settings read, save, and conflict handling
├─ client.js             # Controls beside the DSH composer, usage panel, and settings window
├─ locale/               # Chinese / English strings
├─ cordis.patch.yml      # Plugin registration and default configuration
├─ docs/images/          # Feature screenshots
├─ tools/prune.cjs       # Preview and prune expired memos in bulk
└─ tests/                # Offline unit, UI, and task-loop tests
```

## Offline verification

Run from Windows PowerShell in the plugin directory (adjust `-InstallDir` to your actual installation location):

```powershell
.\tests\run.ps1 -InstallDir 'D:\DeepseekHarness'
```

Tests use DSH's bundled runtime with offline models, in-memory sessions, fictional balances, and test tools; no API key is required. For the current `v1.0.0` package, the module/UI tests, 22 regression scenarios, and the task-loop, cleanup, usage, and balance suites all pass: **All offline tests passed**.
