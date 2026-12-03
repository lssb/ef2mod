// 值守日志：唯一一条能从「游戏里」走到「我这边」的路。
//
// 为什么不是 console.log：这台机器上没有控制台。游戏是 retail 打包的 WebView，chrome://inspect
// 看不到页面，console 等于黑洞（见 docs/operating-client.md §11.1）。所以日志只有两个出口——
// 截图，和写进 localStorage 再从设备用 adb 读回来。这个文件负责后者。
//
// 三条硬约束，都来自设备实测：
//
// 1. **只写 ASCII。** localStorage 的 value 落到 leveldb 之后，中文会被交错字节冲掉：实测
//    `ef2mod.log` 里的中文读回来是 `±Ê\x88`。所以写之前把所有非 ASCII 转成 \uXXXX，
//    读回来 JSON.parse 还能还原成汉字。不转的话，日志在设备上看得见，在我这边是乱码。
//
// 2. **整个数组一次写。** localStorage 没有 append，只能整值重写。所以留一个环形缓冲，
//    溢出时砍掉一半（一次砍一半而不是砍一条，避免每次 push 都写满一次大字符串）。
//
// 3. **实测读取路径**（tools/watch.mjs 照这个实现）：
//      adb root → cat leveldb/*.log *.ldb → 去掉 \x00 → latin-1 解码
//      → rfind(LOG_KEY) → 从那里往后找第一个 '[' → 括号配平取出 JSON
//    不能直接 rfind 之后取定长：leveldb 的 framing 会插在 key 和 value 之间。

export const LOG_KEY = "ef2rest.log";

// 240 条 ≈ 值守一整天（每轮决策一条，心跳最长 10 分钟一条）。再多就开始挤 localStorage。
export const LOG_CAP = 240;

/**
 * JSON.stringify + 把非 ASCII 转成 \uXXXX。
 *
 * 顺序很重要：先 stringify 再转义。反过来的话，字符串里的引号和反斜杠会被二次转义。
 * `\u` 转义在 JSON 里本来合法，所以 parse 回来是等价字符串。
 */
export function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u0080-\uffff]/g, ch => {
    return "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
  });
}

/** 毫秒 → HH:MM:SS（本地时区），日志排版用。 */
export function clockOf(ms) {
  const d = new Date(Number(ms) || 0);
  const pad = n => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * @param {object} opts
 * @param {{getItem(k:string):string|null, setItem(k:string,v:string):void, removeItem?(k:string):void}} opts.store
 * @param {number} [opts.cap]
 * @param {() => number} [opts.now]
 */
export function createLogger({ store, cap = LOG_CAP, now = () => Date.now() } = {}) {
  const mem = [];
  let seq = 0;
  let broken = false;

  // 启动时把上一次会话的日志接上：整夜的价值就在"重启之前发生了什么"。
  try {
    const raw = store && store.getItem(LOG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== "object") continue;
          mem.push(item);
          if (Number(item.s) > seq) seq = Number(item.s) || 0;
        }
        if (mem.length > cap) mem.splice(0, mem.length - cap);
      }
    }
  } catch (_) {
    // 解析失败不该让面板起不来：从头开始记，把这件事本身记下来。
    broken = true;
  }

  const flush = () => {
    if (!store) return;
    try {
      store.setItem(LOG_KEY, asciiJson(mem));
    } catch (_) {
      // quota 满了：砍一半再试一次，还不行就放弃（日志不能拖垮值守）。
      try {
        mem.splice(0, Math.max(1, mem.length >> 1));
        store.setItem(LOG_KEY, asciiJson(mem));
      } catch (_) {}
    }
  };

  const push = (lv, tag, message, extra) => {
    seq += 1;
    const entry = { t: now(), s: seq, lv: String(lv || "info"), tag: String(tag || "-"), m: String(message == null ? "" : message) };
    if (extra && typeof extra === "object") Object.assign(entry, extra);
    mem.push(entry);
    if (mem.length > cap) mem.splice(0, mem.length - (cap >> 1));
    flush();
    return entry;
  };

  return {
    key: LOG_KEY,
    push,
    /** 只往回读，不写。 */
    entries: () => mem.slice(),
    size: () => mem.length,
    lastSeq: () => seq,
    toText: () =>
      mem.map(e => `${clockOf(e.t)} ${String(e.lv).padEnd(4)} ${e.tag} ${e.m}`).join("\n"),
    clear: () => {
      mem.length = 0;
      try {
        if (store && store.removeItem) store.removeItem(LOG_KEY);
        else if (store) store.setItem(LOG_KEY, "[]");
      } catch (_) {}
    },
    /** 启动时解析旧日志失败过。状态页/面板可以据此提示"上次日志损坏"。 */
    wasBroken: () => broken,
  };
}
