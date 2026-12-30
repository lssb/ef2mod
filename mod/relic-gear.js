const goals = ["塔血", "倍速", "任务金币", "勋章"];
const priorities = [[0,1,2,3],[1,0,2,3],[2,1,0,3],[3,1,0,2]];
const empty = () => ({ ids: [], score: [0,0,0,0,0,0] });

function add(score, code, value) {
  if (!Number.isFinite(value)) throw Error("遗物数值不可用");
  const key = code.toLowerCase().split("_")[0];
  const index = ["ourtowerhp","gamespeed","questgoldgain","medal"].indexOf(key);
  if (index >= 0) score[index] += value;
  else if (key === "revivemedal" || key === "medalbuff") score[3] += value;
}
function better(a,b,order) {
  if (!b) return true;
  for (const k of order) {
    const diff = a[k]-b[k];
    if (Math.abs(diff)>1e-13*Math.max(1,Math.abs(a[k]),Math.abs(b[k]))) return diff>0;
  }
  return false;
}
function ceiling(item,limits) {
  return limits ? Math.max(item.limitBreak,limits.getMaxLevelByTrans(item.trans,item.grade)) : item.limitBreak;
}
function itemScore(item, worn, max,limits) {
  // Run the game's value curves on a shadow VO, never edit its inventory.
  const vo = Object.create(item);
  if (max) vo.enhance = item.maxLv + ceiling(item,limits);
  if (!Number.isSafeInteger(vo.enhance) || vo.enhance<0) throw Error("强化数据缺失");
  const score = [0,0,0,0,worn ? item.enhance : 0,worn ? 1 : 0];
  if (vo.skillCode) add(score,vo.skillCode,vo.getSkill1Value());
  if (vo.skillCode2) add(score,vo.skillCode2,vo.getSkill2Value());
  return score;
}
function inventory(data) {
  const all = [...data.equipedList,...data.ownedList];
  const items = new Map(all.map(x=>[x.kindNum,x]));
  if (!items.size || items.size!==all.length || !Number.isSafeInteger(data.maxSlots) ||
      data.maxSlots<data.equipedList.length || data.maxSlots<1 ||
      !same(data.equipedList.map(x=>x.kindNum),data.equipedKindNums))
    throw Error("遗物数据未就绪");
  return items;
}
const same = (a,b) => a.length===b.length && new Set(b).size===a.length && a.every(id=>b.includes(id));

export function planGear(data, sets, goal,limits) {
  const items=inventory(data), worn=new Set(data.equipedKindNums);
  const order=[...priorities[goal],4,5], slots=Math.min(data.maxSlots,items.size);
  const values=new Map(), groups=[], used=new Set();
  if (!sets.length) throw Error("套装表未就绪");
  for (const [id,item] of items) values.set(id,itemScore(item,worn.has(id),true,limits));
  for (const set of sets) {
    const ids=set.itemList.filter(id=>items.has(id));
    if (!ids.length) continue;
    if (ids.length>12) throw Error("套装规模已变化");
    for (const id of ids) {
      if (used.has(id)) throw Error("检测到重叠套装，请等待适配");
      used.add(id);
    }
    groups.push({ids,set});
  }
  for (const id of items.keys()) if (!used.has(id)) groups.push({ids:[id]});
  function evaluate(ids,set) {
    const score=empty().score;
    for (const id of ids) values.get(id).forEach((v,k)=>score[k]+=v);
    if (set) {
      const stages=ids.map(id=>items.get(id).trans).sort((a,b)=>b-a);
      set.numSetList.forEach((need,t)=>{
        if (ids.length>=need) set.skillList[t].forEach((code,i)=>
          add(score,code,set.getValueAt(stages[need-1],t,i)));
      });
    }
    return {ids,score};
  }
  // Disjoint sets: keep the best exact-size subset, then combine by capacity.
  let dp=[empty()];
  const before=empty().score;
  for (const {ids,set} of groups) {
    evaluate(ids.filter(id=>worn.has(id)),set).score.forEach((v,k)=>before[k]+=v);
    const options=[], next=[];
    for (let mask=0;mask<2**ids.length;mask++) {
      const row=evaluate(ids.filter((_,i)=>mask&(1<<i)),set), n=row.ids.length;
      if (better(row.score,options[n]?.score,order)) options[n]=row;
    }
    dp.forEach((a,i)=>options.forEach((b,j)=>{
      if (i+j>slots) return;
      const score=a.score.map((x,k)=>x+b.score[k]);
      if (better(score,next[i+j]?.score,order)) next[i+j]={score,ids:a.ids.concat(b.ids)};
    }));
    dp=next;
  }
  return {...dp[slots],before};
}

function signature(data) {
  return JSON.stringify([data.maxSlots,...[...inventory(data).values()].map(x=>
    [x.kindNum,x.grade,x.trans,x.maxLv,x.limitBreak,x.enhance,data.equipedKindNums.includes(x.kindNum)]
  ).sort((a,b)=>a[0]-b[0])]);
}

export async function equipGear(data,target,service,valid,sync) {
  const items=inventory(data);
  if (target.length!==Math.min(items.size,data.maxSlots) || new Set(target).size!==target.length ||
      target.some(id=>!items.has(id))) throw Error("方案已失效");
  let state=signature(data);
  const check=()=>{if (!valid() || state!==signature(data)) throw Error("状态变化，已停止换装")};
  async function step(method,id,expected) {
    check();
    const res=await service[method](id,true);
    if (!valid()) throw Error("已停止，请核对装备");
    const body=res?.body;
    if (!res?.success || !Array.isArray(body?.treasure?.owned))
      throw Error("换装未确认，请检查当前装备");
    sync(body);
    const now=inventory(data);
    if (!same(expected,data.equipedKindNums) || now.size!==items.size || target.some(x=>!now.has(x)))
      throw Error("装备结果有变化，已停止");
    state=signature(data);
  }
  for (const id of target) {
    if (data.equipedKindNums.includes(id)) continue;
    if (data.equipedKindNums.length>=data.maxSlots) {
      const old=data.equipedKindNums.find(x=>!target.includes(x));
      await step("unequipTreasure",old,data.equipedKindNums.filter(x=>x!==old));
    }
    await step("equipTreasure",id,[...data.equipedKindNums,id]);
  }
}

const modes=["全拉满","仅强化","仅换装"];
function coreCost(x,from,to) {
  const units=(to-from)*(to+from+1)/2;
  const cost=x.openCost.map(c=>Math.floor(c*x.upCost*units));
  if (cost.length!==4 || cost.some(n=>!Number.isSafeInteger(n)||n<0)) throw Error("材料表异常");
  return cost;
}
export function budget(data,ids,limits) {
  const items=inventory(data), cores=[0,0,0,0], rows=[];
  let honor=0;
  for (const x of data.equipedList) if (!ids.includes(x.kindNum))
    coreCost(x,0,x.enhance).forEach((v,i)=>cores[i]-=v);
  for (const id of ids) {
    const x=items.get(id), cap=ceiling(x,limits), end=x.maxLv+cap;
    if (!Number.isSafeInteger(end) || end<x.enhance) throw Error("强化上限异常");
    if (end===x.enhance) continue;
    const fee=cap>x.limitBreak ? limits.getCost(x.grade,x.limitBreak,cap) : 0;
    if (!Number.isSafeInteger(fee) || (cap>x.limitBreak && fee<=0)) throw Error("突破费用异常");
    honor+=fee;
    coreCost(x,x.enhance,end).forEach((v,i)=>cores[i]+=v);
    rows.push({id,end,cap,fee});
  }
  return {rows,honor,cores};
}
function affordable(data,user,bill) {
  if (!(Number(user.honorCoin)>=bill.honor)) throw Error("荣誉币不足，需要 "+bill.honor+"，可切换模式");
  const have=data.getCores();
  if (bill.cores.some((n,i)=>!(have[i]>=n))) throw Error("地下城材料不足，可切换模式");
}
export async function grow(data,user,service,valid,sync,ids,limits,quote) {
  const bill=budget(data,ids,limits);
  if (JSON.stringify(bill.rows)!==JSON.stringify(quote.rows)) throw Error("强化目标已变化，已停止");
  affordable(data,user,bill);
  const check=()=>{
    if (!valid() || !same(ids,data.equipedKindNums)) throw Error("装备变化，停止强化");
    return inventory(data);
  };
  async function send(request) {
    check();
    const result=await request();
    if (!valid() || !result?.success || !Array.isArray(result.body?.treasure?.owned))
      throw Error("强化或突破未确认，请核对装备");
    sync(result.body);
    return check();
  }
  async function batch(final) {
    const items=check(), keys=[], levels=[];
    for (const row of bill.rows) {
      const x=items.get(row.id), level=final?row.end:x.maxLv+x.limitBreak;
      if (x.enhance<level) { keys.push(row.id); levels.push(level); }
    }
    if (!keys.length) return;
    const after=await send(()=>service.batchUpgradeTreasure(keys.join("|"),levels.join("|"),true));
    if (keys.some((id,i)=>after.get(id).enhance!==levels[i])) throw Error("强化未达到预期，已停止");
  }
  await batch(false);
  for (const row of bill.rows) if (row.fee) {
    const x=check().get(row.id), before=Number(user.honorCoin);
    if (!(before>=row.fee) || x.enhance<x.maxLv || limits.getCost(x.grade,x.limitBreak,row.cap)!==row.fee)
      throw Error("突破条件变化，已停止");
    const after=await send(()=>service.limitBreak(row.id,row.cap-x.limitBreak,true));
    if (after.get(row.id).limitBreak!==row.cap || Number(user.honorCoin)!==before-row.fee)
      throw Error("突破或扣款未确认，已停止");
  }
  await batch(true);
}

function verifyPanel(data,sets,buff,plan) {
  const score=empty().score;
  for (const x of data.equipedList) itemScore(x,true,false).forEach((v,k)=>score[k]+=v);
  for (const e of sets.getActiveSetEffects(data.equipedKindNums)) add(score,e.skillCode,e.value);
  const panel=[buff.getBuffList().reduce((n,x)=>n+(x.skillCode==="A_OTH"?x.value:0),0),
    ...["gamespeed","questgoldgain","medal"].map(k=>buff.getGameplayBuff(k)),
    sets.getMedalTotalForKindNums(plan.ids)];
  [...score.slice(0,4),plan.score[3]].forEach((v,k)=>{
    if (!Number.isFinite(panel[k]) || Math.abs(v-panel[k])>1e-9*Math.max(1,Math.abs(v)))
      throw Error("与游戏属性统计不一致，已停止");
  });
}
function fmt(n) {
  if (n>=1e16) return n.toExponential(4)+"%";
  const unit=n>=1e12?3:n>=1e8?2:n>=1e6?1:0;
  return +(n/10000**unit).toFixed(3)+["","万","亿","万亿"][unit]+"%";
}
export function bootRelicGear(scope,dock) {
  const {Button,message}=scope.mineKit();
  const proto=scope.treasureView?.prototype, original=proto?.setData;
  if (!original || !scope.treasureSets || !scope.treasureBuff || !scope.treasureMenu)
    throw Error("找不到遗物搭配组件");
  let busy=false;
  dock.registerActivity("遗物搭配",()=>busy);
  function preview(view,goal,mode) {
    if (busy) return;
    const data=scope.treasureData.getInstance(), player=scope.user.userId;
    const valid=()=>player && player===scope.user.userId && data===scope.treasureData.getInstance();
    try {
      const sets=scope.treasureSets.getInstance(), key=signature(data);
      const limits=mode===0?scope.treasureLimits?.getInstance():null;
      if (mode===0 && !limits?.loaded) return message("突破表未就绪，可切换模式");
      const plan=planGear(data,sets.bookList,goal,limits);
      verifyPanel(data,sets,scope.treasureBuff.getInstance(),plan);
      const reset=data.equipedList.filter(x=>!plan.ids.includes(x.kindNum) && x.enhance>0).length;
      const count=plan.ids.filter(id=>!data.equipedKindNums.includes(id)).length;
      const items=inventory(data);
      const stars=[7,6,5].map(g=>plan.ids.filter(id=>items.get(id).grade===g).length);
      const low=plan.ids.length-stars.reduce((a,b)=>a+b,0);
      const detail=priorities[goal].map(k=>goals[k]+"  "+fmt(plan.before[k])+" → "+fmt(plan.score[k]));
      const bill=mode===2?null:budget(data,plan.ids,limits);
      if (!count && !bill?.rows.length) return message(detail[0]+"\n已是推荐组合（按强化上限）");
      const price=bill?"强化 "+bill.rows.length+" 件，突破耗 "+bill.honor+" 荣誉币\n材料净耗（亿）"+
        bill.cores.map(n=>n>0?Math.ceil(n/1e6)/100:0).join("/"):"不强化、不突破";
      scope.commonConfirm.getInstance().show(modes[mode]+" · "+(limits?"突破满级":"当前上限")+"对比\n"+detail.join("\n")+
        "\n七/六/五星 "+stars.join("/")+(low?"，其他 "+low+" 件":"")+
        "\n装入 "+count+" 件，重置 "+reset+" 件强化并返还材料\n"+price+"\n不改预设，确认执行？",async()=>{
        if (busy) return;
        const previous=view.interactiveChildren;
        try {
          if (!valid() || !view.parent || document.hidden || signature(data)!==key || view.presetBar.requestPending)
            return message("状态变化，请重新计算");
          if (bill) affordable(data,scope.user,bill);
          busy=true;
          view.interactiveChildren=false;
          const service=scope.services.getInstance().treasure;
          const sync=body=>{
            scope.user.setUserInfo(body);
            data.setData(body.treasure,body.dungeon);
            scope.hud.getInstance().updateAll();
          };
          await equipGear(data,plan.ids,service,valid,sync);
          if (bill) await grow(data,scope.user,service,valid,sync,plan.ids,limits,bill);
          message(goals[goal]+"搭配完成 · "+modes[mode]);
        } catch(e) { message(e.message || "换装中断，请核对装备") }
        finally {
          busy=false;
          view.interactiveChildren=previous;
          if (valid() && view.parent) view.setData();
        }
      });
    } catch(e) { message(e.message || "遗物计算失败") }
  }
  const mounted=new WeakSet();
  proto.setData=function(...args) {
    const result=original.apply(this,args);
    if (mounted.has(this)) return result;
    try {
      const menu=scope.treasureMenu.getInstance();
      const make=(label,w,x,y,click)=>{
        const b=new Button(label,w,12);
        b.width=w; b.height=45; b.position.set(x,y); b.onClick=click;
        this.addChild(b);
        return b;
      };
      let mode=0;
      const row=goals.map((name,i)=>make(name,121,8+125*i,this.listBaseY+3,()=>preview(this,i,mode)));
      const action=make(modes[mode],121,508,this.listBaseY+3,()=>{
        mode=(mode+1)%modes.length;
        action.text=modes[mode];
        message(["全拉满 · 强化并用荣誉币突破","仅强化 · 不花荣誉币","仅换装 · 不消耗材料"][mode]);
      });
      row.push(action);
      row.forEach(b=>b.visible=false);
      const top=this.listBaseY,height=this.listBaseHeight;
      const toggle=make("搭配",84,menu.btnPreset.x-88,menu.btnPreset.y,()=>{
        const open=!row[0].visible;
        row.forEach(b=>b.visible=open);
        this.listBaseY=top+(open?52:0);
        this.listBaseHeight=height-(open?52:0);
        this.presetBar.y=this.listBaseY+4;
        this.setPresetBarVisible(this.presetBar.visible);
        toggle.text=open?"收起":"搭配";
      });
      mounted.add(this);
    } catch(e) { console.warn("[relic gear]",e) }
    return result;
  };
}
