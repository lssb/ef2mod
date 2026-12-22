// TreasureTransResultPopup is reused for choose, reroll, pending and final results.
export function presetInfo(data, kindNum) {
  const id = Number(kindNum);
  if (!Number.isSafeInteger(id) || id <= 0 || !data || !Array.isArray(data.presets) || !data.presets.length)
    return { text: "预设数据暂不可用" };
  if (data.presetUnlocked === false) return { text: "遗物预设尚未解锁" };
  const matches = [];
  for (const slot of data.presets) {
    if (!Array.isArray(slot?.kindNums) || !Number.isSafeInteger(slot.slotId) || slot.slotId < 0)
      return { text: "预设数据暂不可用" };
    if (slot.kindNums.some(item => Number(item) === id)) {
      const name = String(slot.label ?? "").replace(/\s+/g," ").trim();
      matches.push({ number: slot.slotId + 1, name });
    }
  }
  if (!matches.length) return { text: "未加入任何预设" };
  matches.sort((a,b) => a.number - b.number);
  return {
    text: "所在预设  " + matches.map(m => "#" + m.number + (m.name ? " " + m.name : "")).join("、"),
    compact: "所在预设  " + matches.map(m => "#" + m.number).join("、")
  };
}

export function bootRelicPresets({ treasureData, treasureTransResult }) {
  const proto = treasureTransResult?.prototype;
  if (!proto?.applyAbilities || !proto.applyChooseLayout || !proto.applyFinalLayout || !treasureData?.getInstance)
    throw Error("找不到遗物超越结果或预设数据");
  const labels = new WeakMap();
  const original = proto.applyAbilities;
  proto.applyAbilities = function (...args) {
    const base = original.apply(this, args);
    let label = labels.get(this);
    try {
      const title = this.lblName;
      if (!label) {
        label = new title.constructor("", 0xffffff, title.getStyle());
        label.eventMode = "none";
        this.contentContainer.addChild(label);
        labels.set(this, label);
      }
      const info = presetInfo(treasureData.getInstance(), this.kindNum);
      label.visible = true;
      label.textColor = info.compact ? 0x92f5b4 : 0xd6d6d6;
      label.x = title.x;
      label.y = title.y + title.height + 6;
      const width = this.width - title.x - 24;
      label.setWrapWidth(width);
      label.text = info.text;
      if (info.compact && (label.height > 54 || label.width > width + 2)) label.text = info.compact;
      // The game positions both bonus lines afresh and uses the return value for everything below.
      const extra = Math.max(0, label.y + label.height + 12 - base);
      this.lblBuffDesc1.y += extra;
      this.lblBuffDesc2.y += extra;
      return base + extra;
    } catch (error) {
      if (label) label.visible = false;
      console.warn("[relic presets]", error);
      return base;
    }
  };
}
