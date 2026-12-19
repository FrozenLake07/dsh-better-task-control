window.__ModuleLoader__.load({
  id: 'dsh-better-task-control',
  factory(require) {
    const React = require('react')
    const { createElement: h, useState, useRef, useEffect, useLayoutEffect, useSyncExternalStore } = React
    const ns = 'local-task-controls'
    const slot = 'conversation.input.right'
    const cleanupSource = 'better-task-control-cleanup'
    const memorySource = 'better-task-control-memory'
    const words = {
      zh: {
        menu: '任务控制', options: '任务选项：结束任务或打开设置',
        pluginSettings: '任务控制设置', pluginSettingsHelp: '调整提醒、收尾和费用保护',
        activityGroup: '任务提醒与收尾', costGroup: '余额与费用',
        quietMinutes: '无进展提醒（分钟）', quietHelp: '可设 1 至 60 分钟。提醒不会中断任务。',
        quietInvalid: '提醒时间必须是 1 至 60 之间的整数。',
        memoryEnabled: '保存并读取收尾备忘', memoryHelp: '仅供同一对话使用。关闭后不再保存或载入，保留已有记录。',
        running: '运行中', paused: '已暂停', finishing: '正在收尾', stopping: '正在中止',
        pause: '暂停任务', resume: '继续任务', play: '继续', finish: '优雅结束', force: '强制结束',
        pauseHelp: '暂停输出和新步骤，当前工具继续运行',
        resumeHelp: '从暂停处继续，不重新发送任务',
        finishHelp: '拦截尚未启动的原任务工具，等待已启动的工具结束。AI 会尝试恢复影响设备使用的临时配置，请核实结果',
        forceHelp: '立即请求中断本轮，已完成的修改不会回滚',
        waitHelp: 'AI 正在尝试收尾，仍可强制结束。系统设置是否恢复请人工核实',
        memo: '查看收尾备忘', memoHelp: '查看此对话的本地记录，或将其删除',
        memoNote: '以下为模型自述，系统设置请人工核实', memoLoading: '正在读取备忘…',
        outcome: '收尾工具调用', success: '成功', errors: '失败', noTools: '本次收尾未调用工具',
        checkState: '请核对实际设置，尤其是未恢复的项目。',
        back: '返回任务菜单', forget: '删除本地备忘', confirmForget: '确认删除', cancel: '取消',
        forgetNote: '仅删除此对话的本地备忘。聊天历史、会话日志和已载入的内容会保留。',
        forgotten: '已删除本地备忘，历史记录仍保留。',
        expired: '此备忘已超出保存期限或条数上限，仅可查看或删除，不会自动载入。',
        close: '关闭', stopChildren: '结束子代理', stopConfirm: '确认结束', stopNote: '将中断全部本地子代理，保留主任务。已完成的操作不会回滚。',
        linkedStop: '结束主任务时会一并中断联动的子代理。',
        queueHint: '收尾期间的插话会排队，待你确认后再处理。',
        queueHeld: '待发消息已保留', queueNote: '可先在队列中调整，确认后开始处理。', releaseQueue: '确认发送',
        usage: '用量明细', turn: '回合', parent: '主任务', priceUnknown: '费用未知',
        missing: '次未报告用量', unpriced: '次无单价', estimated: '次估算 Token', partial: '部分统计',
        input: '未缓存输入', cacheRead: '缓存命中', cacheWrite: '缓存写入', output: '输出', reasoning: '其中推理',
        priceNote: '费用按配置的参考价估算，实际扣费以服务商账单为准。', mainOnly: '当前仅有主任务记录。',
        historyNote: '仅统计本次加载后观察到的本地子代理，重载后无法追溯。', streaming: '生成中的用量为临时估算，完成后会更新。',
        budget: '预算', overBudget: '已达到预算', unknownModel: '未知模型',
        balance: '可用余额', reserve: '预留金额', unavailable: '余额未获取', low: '余额不足', empty: '余额耗尽',
        autoLow: '余额不足，已触发自动收尾', autoEmpty: '余额耗尽，已停止。充值后请核实并继续收尾。',
        budgetExit: '已达到费用限额', finishingExit: '正在自动收尾', completedExit: '收尾已完成', incompleteExit: '收尾未完成',
        recharge: '请充值后核实当前状态，再继续收尾。', checkReply: '收尾回复已生成，请核实实际设置。',
        cleanupDraft: '请先移出草稿和附件。', cleanupQueue: '请先将待发消息移出队列。发送会开启新回合。',
        cleanupBusy: '请先处理待确认事项或等待子代理结束。',
        balanceEnabled: '低余额保护', reserveCNY: '预留人民币（CNY）', reserveUSD: '预留美元（USD）',
        balanceAction: '余额较低时', lastCheck: '上次检查', lowNotice: '余额偏低',
        balanceExplain: '查询当前 DeepSeek 账户或官方 API 的余额。各币种余额均不高于对应预留金额时，执行所选操作。查询失败时不触发。',
        balanceWarnHelp: '仅显示提醒，任务照常运行。余额耗尽时，服务商仍可能拒绝新请求。',
        balanceFinishHelp: '尝试提前收尾。余额耗尽时会请求停止，充值后可继续收尾。',
        budgetEnabled: '每回合费用限额', budgetAmount: '限额', budgetAction: '达到限额时', warn: '仅提醒',
        budgetExplain: '按参考价估算主任务与本地子代理的费用。每个新回合重新计算。',
        settingsNote: '余额查询和计费可能有延迟，收尾也会产生费用。实际支出可能超过限额。',
        settingsSave: '保存设置', settingsLoading: '正在读取设置…', settingsSaving: '正在保存…',
        settingsSaved: '已保存，从下一次检查开始生效。', settingsRefresh: '重新读取',
        settingsInvalid: '金额必须介于 0.000001 和 1,000,000 之间。', settingsFailed: '未能确认设置，请重新读取后核对。',
        settingsStale: '设置已在别处更新，请重新读取后再编辑。', settingsForbidden: '只有所有者可以查看和更改这些设置。',
        agents: '个子代理正在运行', held: '个子代理已联动暂停', link: '联动暂停', unlink: '联动继续',
        linkHint: '一起暂停当前任务与本地子代理，不影响其他会话。已启动的工具可能继续运行。',
        unlinkHint: '恢复本次联动暂停的任务。此前单独暂停的主任务仍保持暂停。',
        parentHeld: '主任务和', localResume: '仅继续主任务', sending: '正在续写…',
        quiet: '已', minutes: '分钟未见新进展', model: '当前步骤', child: '子代理',
        quietHint: '任务可能仍在运行，不会自动终止。', dismiss: '收起提示',
        continue: '断点续写', retryHint: '基于已保存的进度发起新请求，不会自动重放工具',
        continueCleanup: '仅继续收尾', cleanupHint: '发起新请求，仅继续收尾，不恢复原任务',
        aborted: '上次任务已中止', interrupted: '上次任务意外中断', 'max-tokens': '上次回复达到长度上限',
        error: '上次生成中断', newRequest: '续写会发起新请求', busy: '已有任务或待发消息，请先处理。',
        inactive: '会话已变更，请重新打开。', forbidden: '当前没有操作权限。',
        stale: '任务状态已变化，请重新选择。',
        failed: '未能确认操作结果，请先核对任务进度。', refresh: '刷新状态',
      },
      en: {
        menu: 'Task controls', options: 'Task options and settings',
        pluginSettings: 'Task control settings', pluginSettingsHelp: 'Adjust reminders, cleanup and spending controls',
        activityGroup: 'Reminders and cleanup', costGroup: 'Balance and spending',
        quietMinutes: 'Inactivity alert (minutes)', quietHelp: 'Choose 1 to 60 minutes. Alerts never stop the task.',
        quietInvalid: 'Enter a whole number of minutes between 1 and 60.',
        memoryEnabled: 'Save and recall cleanup memos', memoryHelp: 'Memos stay in this conversation. Turning this off stops saving and loading memos and preserves existing records.',
        running: 'Running', paused: 'Paused', finishing: 'Finishing', stopping: 'Stopping',
        pause: 'Pause task', resume: 'Resume task', play: 'Resume', finish: 'Finish gracefully', force: 'Force stop',
        pauseHelp: 'Hold output and new steps. Active tools keep running.',
        resumeHelp: 'Continue this turn without resending the task.',
        finishHelp: 'Block pending tools from the original task and wait for active tools. The AI will try to restore temporary settings. Verify the result.',
        forceHelp: 'Request an immediate stop. Completed changes won’t be undone.',
        waitHelp: 'The AI is attempting cleanup. You can still force stop. Check the system settings afterward.',
        memo: 'View cleanup memo', memoHelp: 'View or delete the local record for this conversation.',
        memoNote: 'The AI wrote this report. Verify the system settings yourself.', memoLoading: 'Loading memo…',
        outcome: 'Cleanup tool calls', success: 'succeeded', errors: 'failed', noTools: 'No tools ran during cleanup',
        checkState: 'Check the actual settings and any unresolved items.',
        back: 'Back to task controls', forget: 'Delete local memo', confirmForget: 'Confirm deletion', cancel: 'Cancel',
        forgetNote: 'Only this conversation’s local memo will be deleted. Chat history, session logs and previously loaded content will remain.',
        forgotten: 'Local memo deleted. History is unchanged.',
        expired: 'This memo exceeds the age or count limit. It can be viewed or deleted and will not load automatically.',
        close: 'Close', stopChildren: 'Stop subagents', stopConfirm: 'Confirm stop', stopNote: 'Stop all local subagents and keep the parent running. Completed actions will remain.',
        linkedStop: 'Ending this task also interrupts its linked subagents.',
        queueHint: 'Messages sent during cleanup will wait in the queue for your confirmation.',
        queueHeld: 'Messages on hold', queueNote: 'Review the queue before starting the next task.', releaseQueue: 'Confirm and send',
        usage: 'Usage details', turn: 'Turn', parent: 'Parent', priceUnknown: 'Cost unknown',
        missing: 'without usage', unpriced: 'without pricing', estimated: 'with estimated tokens', partial: 'Partial',
        input: 'Uncached input', cacheRead: 'Cache read', cacheWrite: 'Cache write', output: 'Output', reasoning: 'Including reasoning',
        priceNote: 'Estimates use configured rates. Check your provider’s bill for actual charges.', mainOnly: 'Only parent usage is available.',
        historyNote: 'Only local subagents observed since loading are counted. Their usage cannot be recovered after reload.', streaming: 'Live estimates update when generation finishes.',
        budget: 'Budget', overBudget: 'Budget reached', unknownModel: 'Unknown model',
        balance: 'Available balance', reserve: 'Reserve', unavailable: 'Balance unavailable', low: 'Low balance', empty: 'Balance depleted',
        autoLow: 'Low balance triggered automatic cleanup.', autoEmpty: 'Balance depleted. Task stopped. Top up, verify the current state, then continue cleanup.',
        budgetExit: 'Spending limit reached', finishingExit: 'Automatic cleanup in progress', completedExit: 'Cleanup completed', incompleteExit: 'Cleanup incomplete',
        recharge: 'Top up and verify the current state before continuing cleanup.', checkReply: 'Cleanup reply received. Verify the actual settings.',
        cleanupDraft: 'Move the draft and attachments aside first.', cleanupQueue: 'Remove queued messages first. Sending starts another turn.',
        cleanupBusy: 'Resolve pending interactions or wait for subagents to finish.',
        balanceEnabled: 'Low balance protection', reserveCNY: 'Reserve in yuan (CNY)', reserveUSD: 'Reserve in dollars (USD)',
        balanceAction: 'When balance is low', lastCheck: 'Last check', lowNotice: 'Low balance',
        balanceExplain: 'Check the current DeepSeek account or official API balance. The selected action applies when every wallet is at or below its reserve. Failed checks trigger no action.',
        balanceWarnHelp: 'Show a warning and let the task continue. The provider may still reject requests when funds run out.',
        balanceFinishHelp: 'Try to finish early. If funds run out, request a stop. Top up before continuing cleanup.',
        budgetEnabled: 'Per-turn spending limit', budgetAmount: 'Limit', budgetAction: 'At the limit', warn: 'Warn only',
        budgetExplain: 'Reference prices estimate costs for the parent and local subagents. Each turn starts a new total.',
        settingsNote: 'Balance checks and billing can lag. Cleanup also uses tokens, so actual spending can exceed the limit.',
        settingsSave: 'Save settings', settingsLoading: 'Loading settings…', settingsSaving: 'Saving…',
        settingsSaved: 'Saved. Changes apply at the next check.', settingsRefresh: 'Reload settings',
        settingsInvalid: 'Amounts must be between 0.000001 and 1,000,000.', settingsFailed: 'Unable to confirm settings. Reload to verify.',
        settingsStale: 'Settings changed elsewhere. Reload before editing.', settingsForbidden: 'Only the owner can view or change these settings.',
        agents: 'active subagents', held: 'subagents paused together', link: 'Pause together', unlink: 'Resume together',
        linkHint: 'Pause this task and its local subagents only. Active tools may keep running.',
        unlinkHint: 'Resume the tasks paused together. A previously paused parent stays paused.',
        parentHeld: 'Parent and', localResume: 'Resume parent only', sending: 'Continuing…',
        quiet: 'Quiet for', minutes: 'min', model: 'Current step', child: 'Subagent',
        quietHint: 'Some tools run silently. This warning never stops a task.', dismiss: 'Dismiss notice',
        continue: 'Continue from checkpoint', retryHint: 'Start a new request from saved progress. Tool calls are not automatically replayed.',
        continueCleanup: 'Continue cleanup only', cleanupHint: 'Start a new request for cleanup only. The original task will stay stopped.',
        aborted: 'Previous task stopped', interrupted: 'Previous task interrupted', 'max-tokens': 'Reached the output limit',
        error: 'Generation interrupted', newRequest: 'Starts a new request', busy: 'There is already a task or a queued message.',
        inactive: 'The session changed. Open it again.', forbidden: 'This operation is not permitted.',
        stale: 'The task changed. Choose again.',
        failed: 'Could not confirm the result. Check task progress before retrying.', refresh: 'Refresh status',
      },
    }

    // DSH can reuse the same primary button for Stop and Send. Only touch a
    // unique native control beside this visible slot in a known composer.
    function useNativeStop(anchor, label, enabled) {
      useLayoutEffect(() => {
        const pill = anchor.current
        const card = pill?.closest('[data-composer-card]')
        const view = card?.ownerDocument.defaultView
        if (!enabled || !label || !view?.MutationObserver || !view.ResizeObserver) return
        const marked = new Map()
        function match() {
          if (pill.closest('[data-composer-card]') !== card || pill.closest('[hidden]') ||
              !pill.getClientRects().length || view.getComputedStyle(pill).visibility !== 'visible' ||
              card.querySelectorAll('.ltc-pill').length !== 1) return
          for (let wrap = pill; wrap.parentElement && wrap.parentElement !== card; wrap = wrap.parentElement) {
            const buttons = [...wrap.parentElement.children].filter(el => el.tagName === 'BUTTON' && el !== wrap)
            const primary = buttons.filter(el => el.hasAttribute('aria-busy'))
            if (!primary.length) continue
            if (primary.length !== 1) return
            const stops = buttons.filter(el => el.getAttribute('aria-label') === label)
            if (stops.length > 1) return
            // During an upload DSH shows a separate Stop beside busy Send.
            const stop = stops[0]
            if (stop && (stop === primary[0] ? stop.getAttribute('aria-busy') !== 'false'
              : primary[0].getAttribute('aria-busy') !== 'true' || !stop.querySelector('svg rect'))) return
            return {
              'data-ltc-wrapper': wrap !== pill ? wrap : null,
              'data-ltc-primary': primary[0],
              'data-ltc-stop': stop && !stop.disabled && !stop.hidden ? stop : null,
            }
          }
        }
        function applyMarkers(next) {
          for (const [attr, element] of marked) {
            if (next?.[attr] === element) continue
            element.removeAttribute(attr)
            marked.delete(attr)
          }
          for (const [attr, element] of Object.entries(next ?? {})) {
            if (!element || marked.has(attr)) continue
            element.setAttribute(attr, '')
            marked.set(attr, element)
          }
        }
        const sync = () => applyMarkers(match())
        const observer = new view.MutationObserver(sync)
        observer.observe(card, { childList: true, subtree: true, attributes: true,
          attributeFilter: ['aria-label', 'aria-busy', 'disabled', 'hidden', 'data-composer-card', 'class'] })
        const resize = new view.ResizeObserver(sync)
        resize.observe(pill)
        sync()
        return () => { observer.disconnect(); resize.disconnect(); applyMarkers(null) }
      }, [label, enabled])
    }

    const styles = `
      [data-ltc-wrapper]:not([hidden]) { display: contents !important; }
      button[data-ltc-primary] { order: 3; }
      button[data-ltc-stop] { display: none !important; }
      .ltc-pill {
        order: 2; flex: none; height: 32px; border-radius: 16px; display: inline-flex;
        align-items: stretch; position: relative; vertical-align: middle;
        background: var(--dsw-alias-brand-primary);
        color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base));
      }
      .ltc-pill button, .ltc-menu button {
        appearance: none; font: inherit; color: inherit; background: none; border: 0;
        display: flex; align-items: center; box-sizing: border-box; cursor: pointer; margin: 0;
      }
      .ltc-pill .ltc-main { gap: 4px; justify-content: center; min-width: 33px; padding: 0 6px 0 9px;
        border-radius: 18px 0 0 18px; font-size: 12px; line-height: 18px; white-space: nowrap; }
      .ltc-pill .ltc-arrow { position: relative; justify-content: center; width: 25px; padding: 0 3px 0 0; border-radius: 0 18px 18px 0; }
      .ltc-arrow::before { content: ''; position: absolute; left: 0; top: 8px; bottom: 8px;
        width: 1px; background: currentColor; opacity: .35; }
      .ltc-pill button:not(:disabled):hover, .ltc-pill button[aria-expanded=true] { background: color-mix(in srgb, currentColor 16%, transparent); }
      .ltc-pill button:disabled { cursor: wait; }
      .ltc-pill button:focus-visible { outline: 2px solid currentColor; outline-offset: -3px; }
      .ltc-pill svg, .ltc-menu svg { display: block; flex: none; }
      .ltc-pill [aria-expanded=true] svg { transform: rotate(180deg); }
      .ltc-live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
      .ltc-menu {
        box-sizing: border-box; position: fixed; z-index: 1120; width: min(292px, calc(100vw - 24px));
        max-height: calc(100dvh - 24px); overflow: auto; padding: 4px; border-radius: 14px;
        background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
        border: 1px solid var(--dsw-alias-border-l1); box-shadow: 0 6px 28px var(--dsw-alias-border-l2);
        font-size: 14px; line-height: 21px; text-align: start; white-space: normal;
      }
      .ltc-menu button { width: 100%; padding: 9px 10px; text-align: start; gap: 10px; border-radius: 10px; }
      .ltc-menu button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
      .ltc-menu button:hover, .ltc-menu button:focus-visible { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
      .ltc-menu small { display: block; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
      .ltc-menu .ltc-danger, .ltc-menu .ltc-error { color: var(--dsw-alias-state-error-primary); }
      .ltc-menu .ltc-note, .ltc-menu .ltc-error { margin: 6px 10px; font-size: 12px; line-height: 18px; }
      .ltc-menu .ltc-note { color: var(--dsw-alias-label-secondary); }
      .ltc-menu .ltc-memo { max-height: 34dvh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
        margin: 6px 10px; font-size: 13px; line-height: 19px; }
      .ltc-menu .ltc-divider { height: 1px; background: var(--dsw-alias-border-l1); margin: 4px 8px; }
      @keyframes ltc-spin { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: no-preference) { .ltc-spin { animation: ltc-spin .9s linear infinite; } }
      @media (pointer: coarse) { .ltc-pill .ltc-arrow { width: 30px; } }
      @media (max-width: 480px) { .ltc-pill .ltc-caption { display: none; } }
    `

    const dockStyles = `
      .ltc-dock { display: grid; gap: 4px; padding: 0 0 6px; min-width: 0; margin-inline: auto;
        width: min(var(--dsh-chat-content-width, 680px), calc(100% - 32px)); }
      .ltc-bar {
        display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0;
        color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1);
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px;
        box-sizing: border-box; padding: 5px 8px 5px 12px; font-size: 13px; line-height: 20px;
      }
      .ltc-bar svg { flex: none; display: block; }
      .ltc-description { flex: 1 1 100px; min-width: 0; overflow-wrap: anywhere; }
      .ltc-description small { margin-inline-start: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .ltc-bar button { display: inline-flex; align-items: center; justify-content: center; gap: 5px;
        padding: 0 10px; min-height: 28px; border-radius: 8px; color: inherit; font: inherit; font-weight: 500;
        border: none; background: var(--dsw-alias-bg-layer-2); cursor: pointer; }
      .ltc-bar button:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l1)); }
      .ltc-bar button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
      .ltc-bar button:disabled { cursor: wait; opacity: .6; }
      .ltc-bar .ltc-hide { color: var(--dsw-alias-label-secondary); background: transparent; padding: 0 6px; }
      .ltc-warning > svg { color: var(--dsw-alias-state-warn-primary); }
      .ltc-bar [role=alert] { color: var(--dsw-alias-state-error-primary); }
      .ltc-bar .ltc-danger { color: var(--dsw-alias-state-error-primary); }
      .ltc-dock .ltc-note, .ltc-dock .ltc-stats { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
      .ltc-dock .ltc-line { justify-content: flex-end; gap: 2px 8px; background: transparent; border: 0; padding: 0; }
      .ltc-line button { min-height: 24px; font-size: 12px; font-weight: 400; padding: 1px 6px; text-align: start;
        background: transparent; color: var(--dsw-alias-label-secondary); min-width: 0; overflow-wrap: anywhere; }
      .ltc-line [aria-expanded=true] svg { transform: rotate(180deg); }
      .ltc-line .ltc-budget { color: var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)); font-weight: 500; }
      .ltc-line .ltc-balance-warning { display: inline-flex; align-items: center; gap: 5px; margin-inline-end: auto;
        padding: 2px 7px; font-size: 12px; font-weight: 500; border-radius: 7px; overflow-wrap: anywhere;
        color: var(--dsw-alias-state-warn-primary, #a35700); background: color-mix(in srgb, currentColor 9%, transparent); }
      .ltc-dock .ltc-detail { overflow: auto; max-height: min(310px, 35dvh); align-content: flex-start; padding: 10px 12px; }
      .ltc-detail .ltc-memo { width: 100%; white-space: pre-wrap; overflow-wrap: anywhere; }
      .ltc-detail .ltc-note { width: 100%; }
      .ltc-usage-row { width: 100%; padding-bottom: 6px; border-bottom: 1px solid var(--dsw-alias-border-l1); overflow-wrap: anywhere; }
      .ltc-usage-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 8px; }
      .ltc-usage-heading strong { font-weight: 600; }
      .ltc-usage-heading span:last-child { margin-inline-start: auto; }
      .ltc-stats, .ltc-line, .ltc-usage-heading { font-variant-numeric: tabular-nums; }
      .ltc-dock .ltc-queue-note { padding: 2px 8px; }
      .ltc-dock .ltc-exit { border-inline-start: 3px solid var(--dsw-alias-brand-primary); }
      .ltc-dock .ltc-exit[data-result=incomplete] { border-inline-start-color: var(--dsw-alias-state-error-primary); }
      .ltc-exit strong { font-weight: 600; }
      .ltc-dock .ltc-wallet { width: 100%; display: flex; gap: 4px 14px; flex-wrap: wrap; font-variant-numeric: tabular-nums; }
      .ltc-wallet span { color: var(--dsw-alias-label-secondary); }
      @media (max-width: 520px) { .ltc-description small { display: block; margin-inline-start: 0; } }
    `

    function icon(name, size = 18) {
      const paths = {
        pause: 'M6 5h4v14H6zM14 5h4v14h-4z', resume: 'M7 4.5 19 12 7 19.5z',
        force: 'M6 5h12q1 0 1 1v12q0 1-1 1H6q-1 0-1-1V6q0-1 1-1z',
        finish: 'M21 11v1a9 9 0 1 1-5-8M8 11.5l4 4L21 6',
        more: 'M6 15l6-6 6 6', wait: 'M20 12a8 8 0 1 1-8-8',
        refresh: 'M20 6v5h-5M4 18v-5h5M20 11A8 8 0 0 0 5 8M4 13a8 8 0 0 0 15 3',
        agents: 'M12 3a3 3 0 1 0 0 6 3 3 0 1 0 0-6M12 9v4M5 16v-3h14v3M5 16a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5M19 16a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5',
        clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',
        caution: 'M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v5M12 17v.2',
        pluginSettings: 'M3 7h3m6 0h9M3 17h9m6 0h3M6 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M12 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
        bookmark: 'M6 4q0-1 1-1h10q1 0 1 1v17l-6-4-6 4z', close: 'M6 6l12 12M6 18 18 6',
      }
      const solid = ['pause', 'resume', 'force'].includes(name)
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true,
        className: name === 'wait' ? 'ltc-spin' : undefined },
      h('path', { d: paths[name], fill: solid ? 'currentColor' : 'none', stroke: 'currentColor',
        strokeWidth: solid ? 1 : 2, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    function useMemoView({ rpc, sessionId, feed, language, t, hasMemo, dock = false }) {
      // Memo operations must never disable the task's force-stop control.
      const memo = useAction(rpc, sessionId, feed)
      const [record, setRecord] = useState(null)
      const [page, setPage] = useState('controls')
      async function readMemo() {
        setPage('memo')
        setRecord(null)
        const value = await memo.send('memo', { language })
        if (value) setRecord(value)
      }
      async function forgetMemo() {
        const value = await memo.send('forget', { language, ...(record?.memoryId ? { memoryId: record.memoryId } : {}) })
        if (value?.removed) {
          setRecord(null)
          setPage('removed')
        }
      }
      function memoButton(label, onClick, danger = false) {
        return h('button', { type: 'button', role: dock ? undefined : 'menuitem', tabIndex: dock ? 0 : -1, disabled: memo.busy,
          className: danger ? 'ltc-danger' : undefined, onClick }, t(label))
      }
      function memoPanel() {
        const back = () => { setPage('controls'); setRecord(null); memo.clearError() }
        return h(React.Fragment, null,
          memoButton(dock ? 'close' : 'back', back),
          memo.error && h('div', { className: 'ltc-error', role: 'alert' }, t(memo.error)),
          page === 'removed' && h('div', { className: 'ltc-note', role: 'status' }, t('forgotten')),
          memo.busy && page === 'memo' && h('div', { className: 'ltc-note', role: 'status' }, t('memoLoading')),
          page === 'memo' && hasMemo && record && h(React.Fragment, null,
            h('div', { className: 'ltc-note' }, t('memoNote')),
            record.expired && h('div', { className: 'ltc-note' }, t('expired')),
            record.evidence && h('div', { className: 'ltc-note' }, record.evidence),
            h('div', { className: 'ltc-memo', tabIndex: dock ? 0 : -1 }, record.summary),
            memoButton('forget', () => setPage('confirm'), true)),
          page === 'confirm' && h(React.Fragment, null,
            h('div', { className: 'ltc-note' }, t('forgetNote')),
            memoButton('cancel', () => { setPage('memo'); memo.clearError() }),
            memoButton('confirmForget', forgetMemo, true)))
      }
      return { page, readMemo, memoPanel }
    }

    function Popup({ id, anchor, t, phase, error, choose, close, linked, hasMemo, rpc, sessionId, feed, language }) {
      const menu = useRef(null)
      const finishing = phase === 'finishing'
      const { page, readMemo, memoPanel } = useMemoView({ rpc, sessionId, feed, language, t, hasMemo })
      useLayoutEffect(() => {
        const panel = menu.current
        const base = anchor.current
        const doc = base.ownerDocument
        const win = doc.defaultView
        function position() {
          const box = base.getBoundingClientRect()
          panel.style.left = `${Math.max(12, Math.min(box.right - panel.offsetWidth, win.innerWidth - panel.offsetWidth - 12))}px`
          panel.style.top = `${Math.max(12, box.top - panel.offsetHeight - 8)}px`
        }
        function outside(e) {
          if (!panel.contains(e.target) && !base.contains(e.target)) close(false)
        }
        position()
        // Enter twice on the trigger must never force-stop a finishing turn.
        const first = panel.querySelector('button:not(.ltc-danger):not(:disabled)')
        ;(first ?? panel).focus({ preventScroll: true })
        doc.addEventListener('pointerdown', outside, true)
        doc.addEventListener('focusin', outside, true)
        win.addEventListener('resize', position)
        const observer = new ResizeObserver(position)
        observer.observe(panel)
        observer.observe(base)
        return () => {
          observer.disconnect()
          doc.removeEventListener('pointerdown', outside, true)
          doc.removeEventListener('focusin', outside, true)
          win.removeEventListener('resize', position)
        }
      }, [phase, error, page])

      function navigate(e) {
        if (e.key === 'Tab') { close(true); return }
        if (!['Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') return close(true)
        if (e.target?.classList?.contains('ltc-memo')) {
          const box = e.target
          if (e.key === 'ArrowDown' && box.scrollTop + box.clientHeight < box.scrollHeight - 1) { box.scrollTop += 32; return }
          if (e.key === 'ArrowUp' && box.scrollTop > 0) { box.scrollTop -= 32; return }
        }
        const items = [...menu.current.querySelectorAll('button:not(:disabled), .ltc-memo')]
        const index = items.indexOf(e.target)
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
          : (index + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
        items[next]?.focus()
      }
      function row(action) {
        return h('button', { type: 'button', role: 'menuitem', tabIndex: -1,
          className: action === 'force' ? 'ltc-danger' : undefined,
          onClick: action === 'memo' ? readMemo : () => { close(true); choose(action) } },
        icon(action === 'memo' ? 'bookmark' : action), h('span', null, t(linked && action === 'resume' ? 'localResume' : action),
          action !== 'refresh' && h('small', null, t(`${action}Help`)),
          linked && (action === 'finish' || action === 'force') && h('small', null, t('linkedStop'))))
      }
      return h('div', { ref: menu, id, tabIndex: -1, className: 'ltc-menu', role: 'menu', 'aria-label': t('menu'), onKeyDown: navigate },
        error && h('div', { className: 'ltc-error', role: 'alert' }, t(error)),
        error === 'failed' ? row('refresh') : h(React.Fragment, null,
          page !== 'controls' ? memoPanel() : h(React.Fragment, null,
            finishing ? h('div', { className: 'ltc-note' }, t('waitHelp')) : row(phase === 'paused' ? 'resume' : 'pause'),
            !finishing && row('finish'), hasMemo && row('memo'), row('pluginSettings')),
          h('div', { className: 'ltc-divider', role: 'separator' }), row('force')))
    }

    const channel = '/local-task-controls'
    const emptyFeed = { subscribe: () => () => {}, getSnapshot: () => null }

    // One shared, abortable Host subscription for the two independent slots.
    // Only reads reconnect. A write whose result was lost is never replayed.
    function createFeed(rpc, sessionId) {
      const listeners = new Set()
      let snapshot = null, reader, retry, cursor
      function publish(value) {
        if (value?.cursor === snapshot?.cursor) return
        snapshot = value
        for (const fn of listeners) fn()
      }
      function stop() {
        clearTimeout(retry)
        reader?.abort()
        reader = undefined
      }
      async function refresh() {
        stop()
        if (!listeners.size) return
        const controller = reader = new AbortController()
        cursor = undefined
        try {
          while (reader === controller) {
            const result = await rpc.call(channel, 'observe', { sessionId, cursor }, controller.signal)
            if (reader !== controller) return
            if (!result.ok) {
              publish(null)
              // A Client rebuild can arrive before the Host is remounted.
              if (result.error.code !== 'forbidden') retry = setTimeout(refresh, 4000)
              return
            }
            if (!result.value?.cursor) throw Error('Missing task status')
            cursor = result.value.cursor
            publish(result.value)
            if (result.value.cold) return
          }
        } catch {
          if (reader !== controller) return
          publish(null)
          retry = setTimeout(refresh, 4000)
        }
      }
      return {
        getSnapshot: () => snapshot,
        subscribe(fn) {
          listeners.add(fn)
          if (listeners.size === 1) {
            window.addEventListener('focus', refresh)
            refresh()
          }
          return () => {
            listeners.delete(fn)
            if (!listeners.size) {
              stop()
              window.removeEventListener('focus', refresh)
            }
          }
        },
        refresh,
      }
    }

    function useAction(rpc, sessionId, feed) {
      const [pending, setPending] = useState('')
      const [error, setError] = useState('')
      const request = useRef(null)
      useEffect(() => () => {
        request.current?.abort()
        request.current = null
      }, [])
      async function send(action, payload) {
        if (request.current) return
        const controller = new AbortController()
        request.current = controller
        setPending(action)
        setError('')
        const timer = setTimeout(() => controller.abort(), action === 'continue' ? 30000 : 8000)
        try {
          const result = await rpc.call(channel, action, { ...payload, sessionId }, controller.signal)
          if (request.current !== controller) return
          if (result.ok) return result.value
          setError(['stale', 'busy', 'forbidden', 'inactive'].includes(result.error.code) ? result.error.code : 'failed')
        } catch {
          if (request.current === controller) setError('failed')
        } finally {
          clearTimeout(timer)
          if (request.current === controller) {
            request.current = null
            setPending('')
            if (action !== 'memo') feed.refresh?.()
          }
        }
      }
      return { busy: !!pending, pending, error, send, clearError: () => setError('') }
    }

    function Controls({ sessionId, turn, t, stopLabel, rpc, Portal, feed, state, language, openSettings }) {
      const { busy, error, send } = useAction(rpc, sessionId, feed)
      const [open, setOpen] = useState(false)
      const anchor = useRef(null)
      const arrow = useRef(null)
      const menuId = React.useId()
      useEffect(() => { if (error) setOpen(true) }, [error])
      function close(focus) {
        setOpen(false)
        if (focus) arrow.current?.focus({ preventScroll: true })
      }
      const phase = state.phase
      const [stopDelayed, setStopDelayed] = useState(false)
      useEffect(() => {
        if (phase !== 'stopping') { setStopDelayed(false); return }
        const timer = setTimeout(() => setStopDelayed(true), 8000)
        return () => clearTimeout(timer)
      }, [phase])
      const fallback = phase === 'stopping' && stopDelayed
      useNativeStop(anchor, stopLabel, !fallback && error !== 'failed')
      if (fallback) return null
      const waiting = phase === 'finishing' || phase === 'stopping'
      const primary = error === 'failed' ? 'refresh' : phase === 'paused' ? 'resume' : 'pause'
      const choose = action => action === 'pluginSettings' ? openSettings()
        : send(action === 'refresh' ? 'state' : action, { turn, token: state.token, language })
      const label = waiting ? t(phase) : t(state.linked && primary === 'resume' ? 'localResume' : primary)
      const hint = waiting || primary === 'refresh' ? label : primary === 'resume'
        ? `${label} · ${t('resumeHelp')}` : `${label} · ${t('pauseHelp')}`
      const caption = waiting ? label : phase === 'paused' && !error ? t('play') : null
      return h('div', { ref: anchor, className: 'ltc-pill',
        role: 'group', 'aria-label': t('menu'), 'data-phase': phase },
        h('style', null, styles),
        h('span', { className: 'ltc-live', role: 'status' }, t(phase)),
        h('button', { type: 'button', className: 'ltc-main', disabled: busy || waiting,
          'aria-label': label, title: hint, 'aria-busy': busy || waiting,
          onClick: () => { close(false); choose(primary) } }, icon(waiting || busy ? 'wait' : primary, 16),
        caption && h('span', { className: 'ltc-caption' }, caption)),
        h('button', { ref: arrow, type: 'button', className: 'ltc-arrow', disabled: busy || phase === 'stopping',
          title: t('options'), 'aria-label': t('options'), 'aria-haspopup': 'menu', 'aria-expanded': open,
          'aria-controls': open ? menuId : undefined, onClick: () => setOpen(!open),
          onKeyDown: e => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true) }
            if (e.key === 'Escape' && open) { e.preventDefault(); close(true) }
          } }, icon('more', 14)),
        open && !busy && phase !== 'stopping' && h(Portal, null,
          h(Popup, { id: menuId, anchor, t, phase, error, close, choose, linked: state.linked,
            hasMemo: state.hasMemo, rpc, sessionId, feed, language })))
    }

    const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
    const amount = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })

    function usageView(usage, balance, autoExit, mainOnly, t, expanded, toggle) {
      function money(value, currency = usage?.currency) {
        const sign = currency === 'CNY' ? '¥' : '$'
        return value > 0 && value < 0.000001 ? `<${sign}0.000001` : sign + amount.format(value)
      }
      const partial = row => row.partial || row.incomplete > 0 || row.missing > 0 || row.unpriced > 0
      function summary(row) {
        const incomplete = partial(row) || (row === usage && (usage.replayed || usage.rows.some(partial)))
        const tokens = row.missing && !row.total ? '—' : (row.estimated ? '≈' : '') + integer.format(row.total)
        const price = !Number.isFinite(row.cost) || (incomplete && row.cost === 0)
          ? t('priceUnknown') : (row.cost > 0 && row.cost < 0.000001 ? '' : '≈') + money(row.cost)
        return [`${tokens} ${row.total === 1 ? 'Token' : 'Tokens'}`, price, incomplete && t('partial')].filter(Boolean).join(' · ')
      }
      function detail(row, index) {
        const name = row.child ? `${t('child')} #${row.child}` : t('parent')
        const model = [row.provider, row.model].filter(Boolean).join(' / ') || t('unknownModel')
        const stats = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning'].map(key =>
          `${t(key)} ${!Number.isFinite(row[key]) || (row.missing && !row.total) ? '—' : integer.format(row[key])}`)
        const counts = ['missing', 'unpriced', 'estimated'].filter(key => row[key] > 0).map(key => `${row[key]} ${t(key)}`)
        return h('div', { className: 'ltc-usage-row', key: index },
          h('div', { className: 'ltc-usage-heading' }, h('strong', null, name),
            h('span', { className: 'ltc-stats' }, model), h('span', null, summary(row))),
          h('div', { className: 'ltc-stats' }, stats.join(' · ')),
          counts.length > 0 && h('div', { className: 'ltc-note' }, counts.join(' · ')))
      }
      const limit = Number.isFinite(usage?.limit) ? `${t('budget')} ${money(usage.limit)}` : ''
      const wallets = balance?.wallets?.filter(w => Number.isFinite(w.amount) && Number.isFinite(w.reserve))
      const unavailable = balance && (balance.status === 'unavailable' || !wallets?.length)
      const balanceLabel = [balance?.lastCheck && t('lastCheck'), unavailable ? t('unavailable') : t('balance')].filter(Boolean).join(' · ')
      const title = usage ? `${t('turn')} ${usage.turn} · ${summary(usage)}` : balanceLabel
      const overBudget = usage?.overBudget && autoExit !== 'budget'
      const button = h('button', { type: 'button', title: t('usage'), 'aria-expanded': expanded, onClick: toggle,
        className: overBudget ? 'ltc-budget' : undefined },
      overBudget ? `${t('overBudget')} · ${title}` : title, icon('more', 13))
      const panel = expanded && h('div', { className: 'ltc-bar ltc-detail', role: 'region', 'aria-label': t('usage'), tabIndex: 0 },
        unavailable ? h('div', { className: 'ltc-note' }, balanceLabel) : wallets?.map(w =>
          h('div', { className: 'ltc-wallet', key: w.currency },
            h('strong', null, w.currency), `${balanceLabel} ${money(w.amount, w.currency)}`,
            h('span', null, `${t('reserve')} ${money(w.reserve, w.currency)}`))),
        usage?.rows.map(detail),
        usage && h('div', { className: 'ltc-note' }, [limit, usage.streaming && t('streaming'), mainOnly && t('mainOnly'),
          t('historyNote'), t('priceNote')].filter(Boolean).join(' ')))
      return { button, panel }
    }

    function TaskNotices({ feed, state, point, report, sessionId, language, rpc, t, waiting, active, queueId, canRelease, usage, mainOnly, blocked }) {
      const { busy, pending, error, send, clearError } = useAction(rpc, sessionId, feed)
      const memo = useMemoView({ rpc, sessionId, feed, language, t, hasMemo: state?.hasMemo, dock: true })
      const showMemo = !active && memo.page !== 'controls'
      const offerMemo = !active && state?.hasMemo && !showMemo
      const [expanded, expand] = useState(false)
      const balance = state?.balance
      const autoExit = report?.autoExit
      const meter = (usage || balance) && !showMemo && usageView(usage, balance, autoExit, mainOnly, t, expanded, () => expand(!expanded))
      const lowFunds = ['low', 'empty'].includes(balance?.status)
      const warnOnly = lowFunds && balance.action === 'warn' && (!autoExit || autoExit === 'budget')
      const balanceWarning = !autoExit && !warnOnly && lowFunds
        ? t(balance.triggered ? balance.status === 'low' ? 'autoLow' : 'autoEmpty' : balance.status) : null
      const [confirm, setConfirm] = useState(null)
      const [hidden, hide] = useState(null)
      const [hiddenReport, dismissReport] = useState(null)
      const notice = state?.warning
      const warningId = notice?.id ?? notice?.since
      const warning = hidden !== warningId && (!waiting || notice?.scope === 'child' || notice?.toolCount > 0 || notice?.tool) ? notice : null
      const link = state?.children > 0
      const blockReason = blocked || (link && point?.cleanup && autoExit ? 'cleanupBusy' : null)
      const confirming = link && confirm && confirm.treeKey === state.treeKey && confirm.token === state.token
      const finishing = state?.phase === 'finishing'
      const heldQueue = queueId != null && !active
      const resume = point && !link && hidden !== point.end
      const showReport = report && (report.result === 'finishing' || hiddenReport !== report.end)
      const reason = autoExit === 'budget' ? 'budgetExit' : autoExit
      const toolCounts = !report ? '' : report.succeeded + report.failed === 0 ? t('noTools')
        : `${t('outcome')} · ${report.succeeded} ${t('success')} / ${report.failed} ${t('errors')}`
      const exitNote = report?.result === 'completed' ? t('checkReply')
        : autoExit === 'empty' ? t('recharge') : t('checkState')
      const sending = pending === 'continue'
      if (!warning && !link && !resume && !showReport && !error && !sending && !showMemo && !offerMemo &&
          !meter && !finishing && !heldQueue && !balanceWarning) return null
      async function continueFromPoint() {
        const value = await send('continue', { end: point.end, turn: point.turn, created: point.created, language })
        if (value?.accepted) hide(point.end)
      }
      const close = (id, dismiss = hide) => h('button', { type: 'button', className: 'ltc-hide', 'aria-label': t('dismiss'),
        title: t('dismiss'), onClick: () => dismiss(id) }, icon('close', 15))
      const linked = state?.linked
      return h('div', { className: 'ltc-dock' },
        h('style', null, dockStyles),
        meter?.panel,
        showMemo && h('div', { className: 'ltc-bar ltc-detail', role: 'region', 'aria-label': t('memo') }, memo.memoPanel()),
        (meter || offerMemo || warnOnly) && h('div', { className: 'ltc-bar ltc-line' },
          warnOnly && h('span', { className: 'ltc-balance-warning', role: 'status', title: t('balanceWarnHelp') },
            icon('caution', 14), [balance.lastCheck && t('lastCheck'), t(balance.status === 'low' ? 'lowNotice' : 'empty'),
              t('warn')].filter(Boolean).join(' · ')),
          offerMemo && h('button', { type: 'button', onClick: () => { expand(false); return memo.readMemo() } },
            icon('bookmark', 13), t('memo')), meter?.button),
        balanceWarning && h('div', { role: 'status',
          className: balance.triggered ? 'ltc-bar ltc-exit' : 'ltc-note ltc-queue-note' }, balanceWarning),
        showReport && h('div', { className: autoExit ? 'ltc-bar ltc-exit' : 'ltc-bar',
          role: 'status', 'data-result': report.result },
          h('span', { className: 'ltc-description' },
            autoExit && h('strong', null, `${t(reason)} · ${t(report.result + 'Exit')}`),
            report.result === 'finishing' ? h('small', null, t('queueHint'))
              : autoExit ? h('small', null, `${toolCounts} · ${exitNote}`)
                : h(React.Fragment, null, toolCounts, h('small', null, exitNote)),
            blockReason && h('small', null, t(blockReason))),
          blockReason && h('button', { type: 'button', disabled: true, title: t(blockReason) }, t('continueCleanup')),
          report.result !== 'finishing' && close(report.end, dismissReport)),
        finishing && !autoExit && h('div', { className: 'ltc-note ltc-queue-note', role: 'status' }, t('queueHint')),
        heldQueue && h('div', { className: 'ltc-bar' },
          h('span', { className: 'ltc-description', role: 'status' }, t('queueHeld'), h('small', null, t('queueNote'))),
          h('button', { type: 'button', disabled: busy || !canRelease,
            onClick: () => send('releaseQueue', { queueId }) }, t('releaseQueue'))),
        link && h('div', { className: 'ltc-bar', role: 'group', 'aria-label': t(linked ? 'unlink' : 'link') },
          icon('agents'), h('span', { className: 'ltc-description', role: 'status' },
            `${state.parentLinked ? t('parentHeld') + ' ' : ''}${state.children} ${t(linked ? 'held' : 'agents')}`,
            confirming && h('small', null, t('stopNote'))),
          confirming ? h(React.Fragment, null,
            h('button', { type: 'button', className: 'ltc-danger', disabled: busy,
              onClick: () => { setConfirm(null); return send('stopChildren', confirm) } }, t('stopConfirm')),
            h('button', { type: 'button', disabled: busy, onClick: () => setConfirm(null) }, t('cancel')))
            : h(React.Fragment, null,
              !finishing && state.phase !== 'stopping' && h('button', { type: 'button', disabled: busy,
                title: t(linked ? 'unlinkHint' : 'linkHint'),
                onClick: () => send(linked ? 'unlink' : 'link', { token: state.token, treeKey: state.treeKey }) },
              icon(linked ? 'resume' : 'pause', 14), t(linked ? 'unlink' : 'link')),
              h('button', { type: 'button', disabled: busy, className: 'ltc-danger',
                onClick: () => setConfirm({ token: state.token, treeKey: state.treeKey }) }, t('stopChildren')))),
        warning && h('div', { className: 'ltc-bar ltc-warning', title: t('quietHint') },
          icon('clock'), h('span', { className: 'ltc-description', role: 'status' },
            `${warning.scope === 'child' ? t('child') + ' · ' : ''}${warning.tool || t('model')} · ${t('quiet')} ${warning.minutes} ${t('minutes')}`,
            h('small', null, t('quietHint'))), close(warningId)),
        sending && !resume && h('div', { className: 'ltc-bar', role: 'status' }, icon('wait', 14), t('sending')),
        resume && h('div', { className: 'ltc-bar' }, icon('bookmark'),
          h('span', { className: 'ltc-description' }, t(point.kind), h('small', null, t(point.cleanup ? 'cleanupHint' : 'newRequest'))),
          h('button', { type: 'button', disabled: busy, 'aria-busy': sending, title: t(point.cleanup ? 'cleanupHint' : 'retryHint'),
            onClick: continueFromPoint },
          !sending && icon('resume', 14), t(sending ? 'sending' : point.cleanup ? 'continueCleanup' : 'continue')), !busy && close(point.end)),
        error && h('div', { className: 'ltc-bar' }, h('span', { className: 'ltc-description', role: 'alert' }, t(error)),
          h('button', { type: 'button', className: 'ltc-hide', 'aria-label': t('dismiss'), onClick: clearError }, icon('close', 15))))
    }

    const settingsVersion = '1.0.0'
    const settingsDialogStyles = `
      .ltc-settings-heading { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .ltc-version { font: 500 12px/20px system-ui, sans-serif; color: var(--dsw-alias-label-secondary);
        border-radius: 6px; background: var(--dsw-alias-bg-layer-2); padding: 1px 7px; }
      .ltc-config-dialog { box-sizing: border-box; margin: auto; padding: 0; position: fixed; inset: 0;
        width: min(690px, calc(100vw - 28px)); max-width: none; max-height: calc(100dvh - 36px); overflow: hidden;
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 18px; background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary); box-shadow: 0 22px 64px rgba(0,0,0,.24); }
      .ltc-config-dialog[open] { display: flex; flex-direction: column; }
      .ltc-config-dialog::backdrop { background: rgba(17,22,37,.42); }
      .ltc-config-dialog .ltc-settings-heading { padding: 16px 20px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .ltc-config-dialog .ltc-settings-heading h2 { margin: 0; font-size: 18px; line-height: 26px; font-weight: 600; }
      .ltc-config-dialog .ltc-x, .ltc-config-launch > button { border: 0; font: inherit; color: inherit; display: inline-flex;
        align-items: center; justify-content: center; border-radius: 9px; height: 32px; cursor: pointer;
        background: var(--dsw-alias-bg-layer-2); gap: 7px; padding: 0 12px; }
      .ltc-config-dialog .ltc-x { margin-inline-start: auto; width: 32px; padding: 0; color: var(--dsw-alias-label-secondary); background: transparent; }
      .ltc-config-dialog .ltc-x:hover, .ltc-config-launch > button:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l1)); }
      .ltc-config-dialog .ltc-x:focus-visible, .ltc-config-launch > button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); }
      .ltc-config-dialog .ltc-settings { min-height: 0; display: flex; flex-direction: column; gap: 0; }
      .ltc-config-dialog .ltc-settings-body { overflow-y: auto; overscroll-behavior: contain; padding: 18px 20px; }
      .ltc-config-dialog .ltc-actions { flex: none; padding: 12px 20px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .ltc-config-launch { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
      @media (max-width: 490px), (max-height: 450px) {
        .ltc-config-dialog { width: calc(100vw - 16px); max-height: calc(100dvh - 16px); border-radius: 12px; }
        .ltc-config-dialog .ltc-settings-heading, .ltc-config-dialog .ltc-actions { padding: 9px 12px; }
        .ltc-config-dialog .ltc-settings-body { padding: 12px; }
        .ltc-config-dialog .ltc-settings section { padding: 12px; }
      }
    `
    const settingsStyles = `
      .ltc-settings-body { display: grid; min-width: 0; gap: 12px; }
      .ltc-settings-body h3 { margin: 0; font-size: 14px; line-height: 20px; font-weight: 600; }
      .ltc-settings-body h3:not(:first-child) { margin-top: 8px; }
      .ltc-settings-body .ltc-rule { margin: 5px 0; height: 1px; background: var(--dsw-alias-border-l1); }
      .ltc-settings .ltc-fields.ltc-reminder { margin: 0; display: flex; align-items: center; justify-content: space-between; }
      .ltc-settings .ltc-reminder label { display: flex; align-items: center; justify-content: space-between;
        font-size: 14px; gap: 12px; font-weight: 600; width: 100%; }
      .ltc-settings .ltc-reminder input { flex: none; width: 82px; font-weight: 400; }
      .ltc-settings .ltc-fields option { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); }
      .ltc-settings { display: grid; gap: 16px; min-width: 0; color: var(--dsw-alias-label-primary); font: inherit; font-size: 14px; line-height: 1.5; }
      .ltc-settings h2 { font-size: 20px; line-height: 28px; margin: 0; font-weight: 600; }
      .ltc-settings p { font-size: 13px; margin: 0; color: var(--dsw-alias-label-secondary); }
      .ltc-settings section { display: grid; gap: 8px; padding: 16px; min-width: 0; border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 14px; background: var(--dsw-alias-bg-layer-1); }
      .ltc-settings .ltc-toggle { display: flex; align-items: center; gap: 14px; justify-content: space-between; cursor: pointer; font-weight: 600; }
      .ltc-toggle input { appearance: none; width: 36px; height: 21px; flex: none; margin: 0; padding: 3px; cursor: pointer;
        box-sizing: border-box; border: 0; border-radius: 12px; background: var(--dsw-alias-label-disabled, #9296a2); }
      .ltc-toggle input::after { content: ''; display: block; width: 15px; height: 15px; background: white; border-radius: 50%; }
      .ltc-toggle input:checked { background: var(--dsw-alias-brand-primary); }
      .ltc-toggle input:checked::after { transform: translateX(15px); }
      .ltc-settings .ltc-fields { display: grid; gap: 12px; margin-top: 4px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px), 1fr)); }
      .ltc-fields label { display: grid; gap: 5px; min-width: 0; font-size: 13px; }
      .ltc-fields input, .ltc-fields select { color: inherit; background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l1);
        min-width: 0; width: 100%; box-sizing: border-box; border-radius: 8px; font: inherit; padding: 5px 9px; height: 34px; }
      .ltc-settings .ltc-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 10px; }
      .ltc-actions [role] { flex: 1 1 140px; font-size: 13px; }
      .ltc-actions [role=alert] { color: var(--dsw-alias-state-error-primary); }
      .ltc-actions button { border: 0; background: var(--dsw-alias-bg-layer-2); color: inherit; cursor: pointer;
        font: inherit; font-weight: 500; min-height: 34px; padding: 6px 14px; border-radius: 9px; }
      .ltc-actions button[type=submit] { background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-primary-foreground, white); }
      .ltc-settings :disabled { opacity: .55; cursor: default; }
      .ltc-settings :focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .ltc-settings [aria-invalid=true] { border-color: var(--dsw-alias-state-error-primary); }
      .ltc-actions button:not(:disabled):hover { filter: brightness(.94); }
    `

    const amountFields = ['reserveCNY', 'reserveUSD', 'budget']
    const validAmount = value => Number.isFinite(+value) && +value >= 0.000001 && +value <= 1000000
    const validMinutes = value => Number.isInteger(+value) && +value >= 1 && +value <= 60

    function Settings({ rpc, t, inDialog = false }) {
      const [form, setForm] = useState(null)
      const [status, setStatus] = useState('settingsLoading')
      const request = useRef(null)
      const busy = status === 'settingsLoading' || status === 'settingsSaving'
      const failed = ['settingsFailed', 'settingsStale', 'settingsForbidden', 'settingsInvalid', 'quietInvalid'].includes(status)
      const locked = busy || status === 'settingsForbidden' || status === 'settingsStale'

      async function sync(payload) {
        if (request.current) return
        const controller = request.current = new AbortController()
        const timer = setTimeout(() => controller.abort(), 10000)
        setStatus(payload ? 'settingsSaving' : 'settingsLoading')
        try {
          const response = await rpc.call(channel, payload ? 'saveSettings' : 'settings', payload ?? {}, controller.signal)
          if (controller !== request.current) return
          if (!response.ok) {
            const code = response.error?.code
            setStatus(code === 'stale' ? 'settingsStale' : code === 'forbidden' ? 'settingsForbidden'
              : code === 'invalid' ? 'settingsInvalid' : 'settingsFailed')
            if (code === 'forbidden') setForm(null)
            return
          }
          // Keep the installed settings; fill missing keys from older forms.
          setForm({ memoryEnabled: true, quietMinutes: 2,
            ...response.value, balanceAction: response.value.balanceAction ?? 'finish' })
          setStatus(payload ? 'settingsSaved' : '')
        } catch {
          if (controller === request.current) setStatus('settingsFailed')
        } finally {
          clearTimeout(timer)
          if (controller === request.current) request.current = null
        }
      }
      useEffect(() => {
        sync()
        return () => { request.current?.abort(); request.current = null }
      }, [rpc])
      function edit(key, value) {
        if (locked) return
        setForm({ ...form, [key]: value })
        setStatus('')
      }
      function save(e) {
        e.preventDefault()
        if (!form || locked) return
        if (!validMinutes(form.quietMinutes)) { setStatus('quietInvalid'); return }
        if (!amountFields.every(key => validAmount(form[key]))) { setStatus('settingsInvalid'); return }
        const values = { ...form, quietMinutes: Number(form.quietMinutes) }
        for (const key of amountFields) values[key] = Number(form[key])
        return sync(values)
      }
      function toggle(key) {
        return h('label', { className: 'ltc-toggle' }, t(key),
          h('input', { type: 'checkbox', role: 'switch', name: key, disabled: locked, checked: form[key],
            onChange: e => edit(key, e.target.checked) }))
      }
      function field(key, label = t(key)) {
        return h('label', null, label, h('input', { type: 'number', name: key, min: 0.000001, max: 1000000,
          step: 'any', disabled: locked, value: form[key], 'aria-invalid': !validAmount(form[key]),
          onChange: e => edit(key, e.target.value) }))
      }
      function actionField(name, choices) {
        return h('label', null, t(name), h('select', { name, disabled: locked, value: form[name],
          onChange: e => edit(name, e.target.value) },
        choices.map(key => h('option', { key, value: key }, t(key)))))
      }
      return h('form', { className: 'ltc-settings', 'aria-busy': busy, onSubmit: save, noValidate: true },
        h('style', null, settingsStyles + (inDialog ? '' : settingsDialogStyles)),
        !inDialog && h('div', { className: 'ltc-settings-heading' }, h('h2', null, t('menu')),
          h('span', { className: 'ltc-version' }, 'v' + settingsVersion)),
        form && h('div', { className: 'ltc-settings-body' },
          h('h3', null, t('activityGroup')),
          h('section', null,
            h('div', { className: 'ltc-fields ltc-reminder' }, h('label', null, t('quietMinutes'),
              h('input', { type: 'number', name: 'quietMinutes', min: 1, max: 60, step: 1, disabled: locked,
                value: form.quietMinutes, 'aria-invalid': !validMinutes(form.quietMinutes),
                onChange: e => edit('quietMinutes', e.target.value) }))),
            h('p', null, t('quietHelp')),
            h('div', { className: 'ltc-rule' }), toggle('memoryEnabled'), h('p', null, t('memoryHelp'))),
          h('h3', null, t('costGroup')),
          h('section', null, toggle('balanceEnabled'), h('p', null, t('balanceExplain')),
            h('div', { className: 'ltc-fields' }, field('reserveCNY'), field('reserveUSD'),
              actionField('balanceAction', ['finish', 'warn'])),
            h('p', null, t(form.balanceAction === 'warn' ? 'balanceWarnHelp' : 'balanceFinishHelp'))),
          h('section', null, toggle('budgetEnabled'), h('p', null, t('budgetExplain')),
            h('div', { className: 'ltc-fields' },
              field('budget', `${t('budgetAmount')} (${form.currency})`),
              actionField('budgetAction', ['finish', 'pause', 'warn']))),
          h('p', null, t('settingsNote'))),
        h('div', { className: 'ltc-actions' },
          status && h('span', { role: failed ? 'alert' : 'status' }, t(status)),
          failed && !['settingsInvalid', 'quietInvalid'].includes(status) && h('button', { type: 'button', onClick: () => sync() }, t('settingsRefresh')),
          form && h('button', { type: 'submit', disabled: locked }, t('settingsSave'))))
    }

    function SettingsDialog({ rpc, t, dismiss }) {
      const modal = useRef(null)
      const heading = React.useId()
      useLayoutEffect(() => {
        const node = modal.current
        const previous = node.ownerDocument.activeElement
        node.showModal()
        node.querySelector('.ltc-x').focus({ preventScroll: true })
        return () => {
          node.close()
          if (previous?.isConnected) previous.focus({ preventScroll: true })
        }
      }, [])
      function keydown(e) {
        e.stopPropagation()
        if (e.key === 'Escape' && !e.nativeEvent?.isComposing) {
          e.preventDefault()
          dismiss()
        }
        if (e.key !== 'Tab') return
        // Keep Tab within the panel even if it is the only window surface.
        const items = modal.current.querySelectorAll('button:enabled, input:enabled, select:enabled')
        const first = items[0], last = items[items.length - 1]
        if (e.shiftKey ? e.target === first : e.target === last) {
          e.preventDefault()
          ;(e.shiftKey ? last : first).focus()
        }
      }
      return h('dialog', { ref: modal, className: 'ltc-config-dialog', 'aria-labelledby': heading,
        'aria-modal': true, onKeyDown: keydown, onCancel: e => { e.preventDefault(); dismiss() } },
      h('style', null, settingsDialogStyles),
      h('div', { className: 'ltc-settings-heading' }, h('h2', { id: heading }, t('pluginSettings')),
        h('span', { className: 'ltc-version' }, 'v' + settingsVersion),
        h('button', { type: 'button', className: 'ltc-x', 'aria-label': t('close'), title: t('close'),
          onClick: dismiss }, icon('close', 18))),
      h(Settings, { rpc, t, inDialog: true }))
    }

    return {
      inject: ['slots', 'locale', 'connection', 'uiConversation', 'uiSession'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(ns, words))
        // Keep the injected wrap-up instruction out of the visible Chat flow.
        // The durable event stays inspectable in the trajectory/session log.
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.betterTaskControl = 'hidden-cleanup-context'
          style.textContent = `div:has(> [data-disclosure-header] [data-context-source="${cleanupSource}"]), div:has(> [data-disclosure-header] [data-context-source="${memorySource}"]) { display: none !important; }`
          document.head.appendChild(style)
          return () => style.remove()
        })
        const t = ctx.locale.bind(ns)
        const native = ctx.locale.bind('conversation')
        function SettingsPage() {
          return h(Settings, { rpc: ctx.connection.rpc, t })
        }
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: ns, order: 85, locale: ns, label: () => t('menu'),
        }, SettingsPage))
        function BundleSettings({ view }) {
          const [open, setOpen] = useState(false)
          if (view !== 'page') return t('pluginSettingsHelp')
          return h('div', { className: 'ltc-config-launch' },
            h('style', null, settingsDialogStyles),
            h('button', { type: 'button', 'aria-haspopup': 'dialog', onClick: () => setOpen(true) },
              icon('pluginSettings', 16), t('pluginSettings')),
            h('span', { className: 'ltc-version' }, 'v' + settingsVersion),
            open && h(SettingsDialog, { rpc: ctx.connection.rpc, t, dismiss: () => setOpen(false) }))
        }
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config', key: 'dsh-better-task-control', locale: ns,
        }, BundleSettings))
        const feeds = new WeakMap()
        function useTask({ sessionId, useSession, useAccess, useProjection }) {
          const ordinary = useSession(s => !s.removed && !s.subagent && s.openState === 'open')
          const active = useSession(s => s.running)
          const allowed = useAccess('session/cancel')
          const source = ctx.uiConversation.binding(sessionId).openTurn
          const turn = useSyncExternalStore(source.subscribe, source.getSnapshot)
          const generation = useSyncExternalStore(ctx.connection.generation.subscribe, ctx.connection.generation.getSnapshot)
          const key = `${sessionId}/${turn}/${generation?.id}`
          const tag = `${key}/${active}`
          let feed = emptyFeed
          if (ordinary && allowed) {
            if (feeds.get(source)?.tag !== tag) feeds.set(source, { tag, feed: createFeed(ctx.connection.rpc, sessionId) })
            feed = feeds.get(source).feed
          }
          const state = useSyncExternalStore(feed.subscribe, feed.getSnapshot)
          const language = ctx.locale.getLocale().active.startsWith('zh') ? 'zh' : 'en'
          return { key, sessionId, turn, t, ordinary, active, feed, state, rpc: ctx.connection.rpc, language }
        }
        function TaskSlot(props) {
          const task = useTask(props)
          const Portal = props.useDocumentPortal()
          // Settings live outside the turn-keyed controls. A task may finish
          // while the person is editing the form, without losing their draft.
          const [settingsOpen, setSettingsOpen] = useState(false)
          // Never hide native Stop until the Host has confirmed this exact turn.
          const visible = task.active && task.turn != null && task.state?.turn === task.turn
          if (!visible && !settingsOpen) return null
          return h(React.Fragment, null,
            visible && h(Controls, { ...task, Portal, stopLabel: native('input.stop'), openSettings: () => setSettingsOpen(true) }),
            settingsOpen && h(Portal, null, h(SettingsDialog, { rpc: task.rpc, t, dismiss: () => setSettingsOpen(false) })))
        }
        function DockSlot(props) {
          const task = useTask(props)
          const checkpoint = props.useProjection('localTaskCheckpoint')
          const outcome = props.useProjection('localTaskCleanupStatus', row => row ?? null)
          const lastUsage = props.useProjection('localTaskUsage', row => row ?? null)
          const queued = props.useProjection('inbox', inbox => Boolean(inbox?.['next-turn']?.length ||
            inbox?.['next-step']?.some(m => m?.source?.kind === 'user')))
          const pending = props.useSession(s => s.awaitingFirstTurn || s.pendingSubmissions.length > 0)
          const draft = props.useInput(s => s.phase !== 'plain' || !!s.draft.trim() || !!s.attachmentIds.length || !!s.queue.length)
          const prompt = props.useAccess('session/prompt')
          const interactions = ctx.uiSession.pendingInteractions
          const waiting = useSyncExternalStore(interactions.subscribe, interactions.getSnapshot).has(task.sessionId)
          if (!task.ordinary) return null
          const queueId = task.state?.queueId ?? null
          const point = prompt && !task.active && !pending && !draft && !queued && !waiting && queueId == null ? checkpoint : null
          // Drafts and attachments only change visibility. Remounting here would
          // abort a continuation while the Host is still opening the session.
          // Automatic exits are durable. Neither typing nor a pending queue
          // should hide the result or implicitly dismiss its checkpoint.
          const report = outcome?.autoExit || (!task.active && !pending && !draft && !point) ? outcome : null
          const blocked = outcome?.result === 'incomplete' && checkpoint?.cleanup && prompt && !task.active && !point
            ? queued || queueId != null ? 'cleanupQueue' : draft ? 'cleanupDraft' : 'cleanupBusy'
            : null
          const usage = task.state?.usage ?? lastUsage
          return h(TaskNotices, { ...task, point, report, blocked, waiting, queueId, canRelease: prompt && !pending && !waiting,
            usage: !task.active || usage?.turn === task.turn ? usage : null, mainOnly: !task.state?.usage })
        }
        ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, id: ns, order: 1000 }, TaskSlot))
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'local-task-notices', order: 30,
        }, DockSlot))
      },
    }
  },
})
