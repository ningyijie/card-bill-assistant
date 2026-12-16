// 一批导入并发完成时合并检查；推送失败不会使已保存的账单被误判为导入失败。
let pending = false;
let running = false;
export function afterSpendImport() {
  pending = true;
  if (running) return;
  running = true;
  void (async () => {
    try {
      const { checkRewardCeilings } = await import('../../jobs/scheduler');
      const { syncReturnBills } = await import('../returns/rules');
      const { isUpgradeBusinessBlocked } = await import('../upgrades/upgrade.runtime');
      while (pending) {
        pending = false;
        if (!isUpgradeBusinessBlocked()) await Promise.all([syncReturnBills(), checkRewardCeilings()]);
      }
    } catch {
      console.error('[job] 奖励上限检查失败，稍后由每日提醒重试');
    } finally {
      running = false;
    }
  })();
}
