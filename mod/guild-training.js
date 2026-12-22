// Use the native squad panel's own boost handler for wallet, state and redraw.
export function installTraining(Popup, {guildBarracks, user, commonConfirm, mineKit}) {
  const proto = Popup.prototype;
  const { open, hide, onBarrackBoost, onBarrackBoostConfirm } = proto;
  if (!guildBarracks || !commonConfirm || ![open,hide,onBarrackBoost,onBarrackBoostConfirm].every(f=>typeof f==="function"))
    throw Error("公会训练组件不可用");
  const {Button, message} = mineKit();
  let active, running;
  const roster = v => JSON.stringify(v.squads.map(s=>[s.heroKindNum,s.heroTrans,s.barrackKindNum]));
  // Compare higher tiers first. At capacity the game can still replace lower tiers.
  function rank(counts) {
    return counts.reduce((score,n,i)=>score+Math.floor(Math.max(0,n))*(i+1),0);
  }
  function camp(pool, kind) {
    const data = guildBarracks.getInstance(), tribe = Math.ceil(kind/4);
    const state = data.getStateForPool(tribe,pool);
    if (!state?.unlockedKinds?.includes(kind)) return;
    const book = data.getBooksByTribe(tribe).find(b=>b.kindNum===kind);
    if (!book) return;
    const teachers = data.computeInstructorsForBarrack(book);
    return {
      ready: () => data.canBoostBarrack(book,state,teachers,3600,undefined,pool),
      score: hours => rank(data.computeSoldierProgress(book,state,teachers,hours*3600,undefined,pool)),
      limit: 5*(book.maxNum || 30)
    };
  }
  function allCamps(pool) {
    const data = guildBarracks.getInstance(), kinds = new Set();
    for (let tribe=1; tribe<=4; tribe++) {
      for (const {kindNum:k} of data.getBooksByTribe(tribe)) {
        if (Number.isInteger(k) && Math.ceil(k/4)===tribe) kinds.add(k);
      }
    }
    const plan = [];
    for (const k of kinds) {
      const b = camp(pool,k);
      if (!b?.ready()) continue;
      let score = b.score(0), hours = 0;
      while (score < b.limit) {
        const next = b.score(hours+1);
        if (!(next>score)) break;
        hours++;
        score = next;
      }
      if (hours) plan.push({k,hours});
    }
    return plan;
  }
  function valid(s) {
    const v = s.v;
    return active===s && v.parent && v.boostEnabled && v.pool===s.pool && s.player &&
      s.player===user.userId && !document.hidden && !v.barracksMutating;
  }
  function paint(s) {
    s.team.text = running===s ? "停止 " + s.done + "/" + s.total : "全种族拉满";
    s.multi.text = s.batch ? "单营×10 ✓" : "单营×10";
  }
  function cancel() {
    if (active) {
      active.stop = true;
      active.team.visible = active.multi.visible = false;
      active = null;
    }
  }
  function request(s, single) {
    if (running || !valid(s)) return;
    const v = s.v, cost = Popup.BOOST_GEM_COST, key = roster(v);
    const slot = v.selectedSlot;
    if (single!==undefined && (!single || !v.barrackVOs?.some(b=>b.barrackKindNum===single && b.canBoost))) return message('当前兵营不可加速');
    if (!Number.isSafeInteger(cost) || cost<=0) return message("未识别训练价格");
    if (!Number.isFinite(user.gem) || user.gem<cost) return message("钻石不足");
    let plan;
    try {
      plan = single ? (camp(s.pool,single)?.ready() ? [{k:single,hours:10}] : []) : allCamps(s.pool);
    } catch { return message("无法读取兵营训练进度"); }
    if (!plan.length) return message("没有可加速的已解锁兵营");
    const estimate = plan.reduce((sum,b)=>sum+b.hours,0);
    const budget = Math.min(estimate,Math.floor(user.gem/cost));
    const guild = guildBarracks.getInstance().statesGuildId;
    const title = single ? "所选兵营最多训练 10 次" : "全种族拉满 " + plan.length + " 个兵营（含未上阵）";
    let confirmed = false;
    commonConfirm.getInstance().show(title + "？\n每次加速 1 小时，消耗 " + cost +
      " 钻。\n最多 " + budget*cost + " 钻" + (budget<estimate ? "，余额不足以完成全部训练。" : "，不可加速即跳过。"), async () => {
      if (confirmed || running || !valid(s)) return;
      confirmed = true;
      running = s;
      s.stop = s.batch = false;
      s.done = 0;
      s.total = budget;
      paint(s);
      let reason = "";
      try {
        training: for (const {k} of plan) {
          while (true) {
            if (s.stop || !valid(s) || roster(v)!==key || Popup.BOOST_GEM_COST!==cost ||
                guildBarracks.getInstance().statesGuildId!==guild ||
                (single && (slot!==v.selectedSlot || v.mode!==1))) { reason="已停止"; break training; }
            const b = camp(s.pool,k);
            if (!b?.ready()) break;
            if (s.done>=budget) { reason="已达确认上限"; break training; }
            const before = user.gem, score = single ? 0 : b.score(0);
            if (!Number.isFinite(before) || before<cost) { reason="钻石不足"; break training; }
            await onBarrackBoost.call(v,k);
            if (user.userId!==s.player || user.gem!==before-cost) { reason="扣款未确认，已停止"; break training; }
            s.done++;
            if (active!==s) break training;
            paint(s);
            if (!single && !(camp(s.pool,k)?.score(0)>score)) {
              reason="进度未更新，已停止"; break training;
            }
            if (s.done<budget) await new Promise(resolve=>setTimeout(resolve,120));
          }
        }
      } catch { reason="训练异常，已停止"; }
      finally {
        running = null;
        if (active===s) {
          paint(s);
          message("已训练 " + s.done + " 次，消耗 " + s.done*cost + " 钻 " + reason);
        }
      }
    });
  }
  proto.open = async function(...args) {
    cancel();
    const result = await open.apply(this,args);
    if (!this.parent || !this.boostEnabled || !["raid","war"].includes(this.pool)) return result;
    const anchor = this.btnClearAll;
    if (!this.ef2Training) {
      const team = new Button("全种族拉满",126,12), multi = new Button("单营×10",112,12);
      this.addChild(team,multi);
      this.ef2Training = {team,multi};
    }
    const {team,multi} = this.ef2Training;
    const s = active = {v:this,player:user.userId,pool:this.pool,team,multi,batch:false};
    team.width=126; multi.width=112;
    team.height=multi.height=anchor.height;
    multi.position.set(anchor.x-120,anchor.y);
    team.position.set(anchor.x-254,anchor.y);
    team.visible=multi.visible=true;
    team.onClick = () => {
      if (running===s) { s.stop=true; team.text="停止中"; }
      else request(s);
    };
    multi.onClick = () => {
      if (running || !valid(s)) return;
      s.batch=!s.batch;
      paint(s);
      if (s.batch) message("点击目标兵营的加速按钮，确认后最多训练 10 次");
    };
    paint(s);
    return result;
  };
  proto.onBarrackBoostConfirm = function(k) {
    if (running) return;
    if (active?.v===this && active.batch) return Number.isInteger(k) && request(active,k);
    return onBarrackBoostConfirm.call(this,k);
  };
  proto.hide = function(...args) {
    if (active?.v===this) cancel();
    return hide.apply(this,args);
  };
}

export async function bootTraining(scope) {
  const {GuildWarSquadsPopup} = await import(new URL("/assets/chunks/GuildWarSquadsPopup.js",window.location.origin).href);
  installTraining(GuildWarSquadsPopup,scope);
}
