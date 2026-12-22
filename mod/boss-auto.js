const SPEEDS = [1, 2, 4, 8];
const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
const save = (key,value) => { try { localStorage.setItem(key,String(value)); } catch {} };

// Scale the raid limit with combat frames. Keep the native real-time deadline as an upper bound.
export function raidClock() {
  let startFrame = 0, startWall = 0, startLocal = 0, speed = 1;
  function elapsed(frame, wall) {
    const simulation = speed === 1 ? 0 : (frame - startFrame) * 1000 / 60;
    return startLocal + Math.max(simulation, wall - startWall);
  }
  return { elapsed, change(frame,wall,next) {
    startLocal = elapsed(frame,wall);
    startWall = wall;
    startFrame = frame;
    speed = next;
  }};
}

export function chooseSkills(battle) {
  const system = battle.raidEmblemSystem;
  const skills = [];
  let hp = 0, max = 0, critical = false, engaged = !!battle.introBossEngaged;
  for (let i = 0; i < battle.corpUnits.length; i++) {
    if (battle.corpWipedFlags[i]) continue;
    const live = battle.getAliveCorpUnits(i);
    if (!live.length) continue;
    for (const u of live) {
      engaged ||= u.totalDamageDealt > 0;
      if (u.maxHp > 0) {
        hp += Math.max(0, u.hp);
        max += u.maxHp;
        critical ||= u.hp < u.maxHp * .42 && u === battle.corpHero[i];
      }
    }
    const id = system.getCorpContext(i)?.active?.skillId;
    if (id) skills.push({i,id,...system.getHudState(i)});
  }
  if (!engaged) return [];
  const ready = skills.filter(s => s.cooldownRemainingFrames === 0 && s.activeRemainingFrames === 0);
  const running = id => skills.some(s => s.id === id && s.activeRemainingFrames > 0);
  const actions = [];
  function add(id, enabled = true) {
    const skill = ready.find(s => s.id === id);
    if (skill && enabled && !running(id)) actions.push(skill.i);
  }
  add("massHeal", critical || (max > 0 && hp / max < .78));
  const target = battle.aggroTargetCorp >= 0 ? battle.aggroTargetCorp : battle.getHighestAggroCorpIndex();
  const tank = ready.find(s => s.id === "taunt");
  add("taunt", tank && target >= 0 && target !== tank.i && !(battle.forcedAggroFrames > 0));
  add("weakenBoss");
  const near = skills.some(s => s.id === "weakenBoss" && s.cooldownRemainingFrames > 0 && s.cooldownRemainingFrames <= 90);
  const burst = !near || running("weakenBoss") || ready.some(s => s.id === "weakenBoss") ||
    battle.getRemainingTimeSeconds() <= 3;
  add("frenzy",burst);
  add("allOutAttack",burst);
  return actions;
}

export function fireWeapons(battle) {
  if (!battle.crossbows?.length) return;
  const point = battle.catapultAimPoint();
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
  for (const weapon of battle.crossbows) {
    if (weapon.dragging || weapon.phase !== "idle") continue;
    if (weapon.tapTarget) {
      if (!weapon.isReady() || !weapon.arm) continue;
    } else {
      if (!weapon.isCharged || !weapon.spine || !weapon.arrowTexture) continue;
      if ((point.y - weapon.baseY) * (weapon.down ? 1 : -1) <= 0) continue;
    }
    const global = weapon.root?.parent?.toGlobal(point);
    if (!global) continue;
    const tap = {global, stopPropagation(){}};
    weapon.onDown(tap);
    if (weapon.dragging) weapon.onUp(tap);
  }
}

export function bootBoss({raidBattle: Raid, mineKit, user},dock) {
  const proto = Raid?.prototype;
  const required = ["updateRaidEmblems","cleanup","battleElapsedMs","reportRaidResult","activateRaidEmblem"];
  if (!mineKit || !required.every(k => typeof proto?.[k] === "function")) throw Error("找不到 Boss 战斗组件");
  const { Button, message } = mineKit();
  const states = new WeakMap();
  const { updateRaidEmblems, cleanup, battleElapsedMs, reportRaidResult } = proto;
  const wall = b => battleElapsedMs.call(b);
  let current;
  dock.registerActivity("Boss 战斗", () => !!current && !current.battleEnded);
  function mount(b) {
    const root = b.hud.root;
    const prefix = "ef2.raid." + user.userId + ".";
    const state = { clock:raidClock(), player:user.userId, auto:read(prefix+"auto")==="1", speed:1 };
    states.set(b,state);
    current = b;
    const auto = new Button("Auto",120,12), speed = new Button("1×",80,12);
    state.buttons = [auto,speed];
    auto.position.set(112,12);
    speed.position.set(240,12);
    auto.width = 120; speed.width = 80;
    auto.height = speed.height = 48;
    root.addChild(auto,speed);
    const refresh = () => {
      auto.text = state.auto ? "Auto ON" : "Auto OFF";
      speed.text = state.speed + "×";
    };
    const alive = () => states.get(b) === state && !b.battleEnded && state.player === user.userId;
    auto.onClick = () => {
      if (!alive()) return;
      state.auto = !state.auto;
      save(prefix+"auto",state.auto ? 1 : 0);
      refresh();
    };
    function change(next) {
      state.clock.change(b.battleTime,wall(b),next);
      b.speedHelper.apply(next);
      state.speed = next;
      refresh();
    }
    speed.onClick = () => {
      if (!alive()) return;
      change(SPEEDS[(SPEEDS.indexOf(state.speed)+1)%SPEEDS.length]);
      save(prefix+"speed",state.speed);
    };
    const stored = Number(read(prefix+"speed"));
    if (SPEEDS.includes(stored) && stored !== 1) change(stored);
    else refresh();
    return state;
  }

  proto.battleElapsedMs = function () {
    const state = states.get(this), actual = wall(this);
    return state && !state.reporting ? state.clock.elapsed(this.battleTime,actual) : actual;
  };
  // Server result processing continues to use the original wall time and native damage cap.
  proto.reportRaidResult = function (...args) {
    const state = states.get(this);
    if (!state) return reportRaidResult.apply(this,args);
    state.reporting = true;
    try { return reportRaidResult.apply(this,args); }
    finally { state.reporting = false; }
  };
  proto.updateRaidEmblems = function (...args) {
    const result = updateRaidEmblems.apply(this,args);
    if (!this.hud?.root || this.battleEnded) return result;
    try {
      const state = states.get(this) ?? mount(this);
      if (state.auto && !document.hidden && state.player === user.userId && this.battleTime % 10 === 0 &&
          this.boss?.isAlive && !this.boss.removed && !this.boss.isUntagetable && this.raidEmblemSystem.isReady()) {
        for (const index of chooseSkills(this)) this.activateRaidEmblem(index);
        fireWeapons(this);
      }
    } catch (error) {
      const state = states.get(this);
      if (state) {
        state.auto = false;
        if (state.buttons) state.buttons[0].text = "Auto OFF";
      }
      console.warn("[boss]",error);
      message("Boss 自动操作已停止");
    }
    return result;
  };
  proto.cleanup = function (...args) {
    states.delete(this);
    if (current === this) current = null;
    return cleanup.apply(this,args);
  };
}
