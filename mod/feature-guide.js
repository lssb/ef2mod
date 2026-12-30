const FEATURES = [
  ["招募", "招募页可批量招募和随时停止。面板可设轮数、钻石和勋章预算，余额不足或超预算即停。"],
  ["商店", "面板可按粉钻预算批量购买礼包和限时商品。战斗的荣誉商店可批量召唤 5 星英雄，最多 50 次。"],
  ["遗物", "「搭配」按实际超越计算塔血、倍速、任务金币或勋章。右侧切换全拉满（耗材料和荣誉币）、仅强化、仅换装。确认后执行，卸下退材料，不改预设。超越时显示所在预设。"],
  ["休息", "面板显示休息状态或剩余冷却。无冷却时直接开始，有冷却时先确认钻石费用，再用游戏的「全部缩短」一次清零并开始休息。休息中可点「结束灵魂休息」打开原生领取窗口。"],
  ["精灵高原", "默认只扫收藏。点亮左侧「全宠物」才会扫全部，优先收藏。再点切回收藏。只扫三星关卡，门票用完即停。"],
  ["节日拜访", "万圣节、圣诞节的拜访页点一键拜访，先好友后邻居。优先棋盘缺卡，同为缺卡优先心愿。再点停止，不花钻刷新。"],
  ["征服", "已通关单关点「扫荡 Max」用现有票扫完可用次数。特性页按下一关推荐加点，缺五星英雄时比较补英雄路线。每次确认最多 64 点，无点时可预览更高的英雄种类数，不自动重置。战斗支持 1×、2×、4×、8×。"],
  ["军团战养成", "英雄和士兵批量升星、全色水晶批量合成、用完英雄券和水晶券。"],
  ["军团战闯关", "章节页可领全部首通奖励、连续挑战未通关章节。已通关章节可扫荡 1 次或 10 次。单人 Auto 会选卡并续战。"],
  ["公会快训", "快速训练页点「全种族拉满」训练当前兵池所有已解锁兵营，包含未上阵兵营。点「单营×10」后点目标兵营加速。确认后按次扣钻，满员跳过，余额不足即停，点停止可中断。"],
  ["Boss 战", "世界和公会 Boss 可切换 1×、2×、4×、8×。Auto 会释放徽章技能、瞄准并使用弩炮和投石车。默认关闭，按账号记住设置。"],
  ["战斗倍速", "高原、塔、普通地下城和军团战单人闯关支持 1×、2×、4×、8×。高原、塔和地下城的开场倒计时也跟随倍速。"],
  ["ef2 状态", "查看 Mod 版本并检查更新。调试区可查看工具加载状态、诊断链路、切换来源或回到快照。"],
];

export function installFeatureGuide(dock) {
  const guide = document.createElement("dl");
  guide.id = "ef2-feature-guide";
  guide.style.cssText = "margin:0;display:grid;gap:0;overflow-wrap:anywhere";

  for (const [index, [name, description]] of FEATURES.entries()) {
    const row = document.createElement("div");
    row.style.cssText = index ? "padding:6px 0;border-top:1px solid #5c4a33" : "padding:0 0 6px";
    const term = document.createElement("dt");
    term.textContent = name;
    term.style.cssText = "font-weight:bold;color:#ffe9b8";
    const details = document.createElement("dd");
    details.textContent = description;
    details.style.cssText = "margin:1px 0 0;color:#e8d9b5";
    row.append(term, details);
    guide.append(row);
  }

  dock.register({ id: "guide", label: "功能", element: guide, isAvailable: () => true });
}
