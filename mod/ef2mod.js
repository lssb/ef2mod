// EF2 mod entry — pulled from the repo by assets/ef2-shim.js on every launch.
//
// install() is called once the game's own module has finished evaluating. Each tool is installed
// independently: a tool whose symbols went missing in a game update throws here and is skipped,
// while the others (and the game) keep running.
import { createDock } from "./ui-shell.js?v=202612310151";
import { installFeatureGuide } from "./feature-guide.js?v=202612310151";
import { installStatusPanel } from "./status-panel.js?v=202612310151";
import { bootRecruit } from "./boot-recruit.js?v=202612310151";
import { bootShop } from "./boot-shop.js?v=202612310151";
import { bootTraining } from "./guild-training.js?v=202612310151";
import { bootBoss } from "./boss-auto.js?v=202612310151";
import { bootRelicPresets } from "./relic-presets.js?v=202612310151";
import { bootRelicGear } from "./relic-gear.js?v=202612310151";
import { bootRest } from "./rest-panel.js?v=202612310151";
import { bootHalloween } from "./halloween.js?v=202612310151";
import { bootSpirit } from "./spirit-batch.js?v=202612310151";
import { bootLegion } from "./legion-batch.js?v=202612310151";
import { bootBattleSpeed } from "./battle-speed.js?v=202612310151";
import { bootLegionRun } from "./legion-run.js?v=202612310151";
import { bootHonorSummon } from "./honor-summon.js?v=202612310151";
import { bootConquest } from "./conquest.js?v=202612310151";

export const payloadVersion = "202612310151";

const TOOLS = [
  ["recruit", bootRecruit],
  ["shop", bootShop],
  ["training", bootTraining],
  ["boss", bootBoss],
  ["relicpresets", bootRelicPresets],
  ["relicgear", bootRelicGear],
  ["rest", bootRest],
  ["halloween", bootHalloween],
  ["spirit", bootSpirit],
  ["legion", bootLegion],
  ["battlespeed", bootBattleSpeed],
  ["legionrun", bootLegionRun],
  ["honorsummon", bootHonorSummon],
  ["conquest", bootConquest],
];

export async function install(ctx) {
  const scope = ctx.scope || {};
  const missing = [];
  const dock = createDock();

  for (const [id, boot] of TOOLS) {
    try {
      await boot(scope, dock);
    } catch (error) {
      missing.push(id + ": " + ((error && error.message) || error));
    }
  }

  try {
    installStatusPanel(scope, dock, { config: ctx.config });
  } catch (error) {
    missing.push("status: " + ((error && error.message) || error));
  }

  installFeatureGuide(dock);
  dock.start();
  window.__ef2mod.installed = {
    from: ctx.config && ctx.config.version,
    failures: missing,    symbols: Object.keys(scope).filter(key => scope[key] !== undefined).length,
  };
  // The console is unreachable on a retail phone, so a tool that failed to install has to reach the
  // same log the status tab reads — otherwise the only symptom is a missing tab and no reason for it.
  if (missing.length) {
    console.warn("[ef2mod] tools that did not install:", missing);
    if (typeof ctx.record === "function") ctx.record("install", missing.join(" | "));
  }
  return window.__ef2mod.installed;
}
