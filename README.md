# ef2mod

Endless Frontier 2 的运行时注入载荷（mod），由游戏壳内的加载器从 CDN 拉取。

这个仓库只放构建产物 `mod/`，源码不在公开范围。加载器不在仓库里——它被追加在 APK 的
`assets/ef2-shim.js` 上，属于包的一部分，官方 OTA 覆盖不到。

## 为什么载荷要去 CDN 拉

游戏壳把页面锁在 `https://tower.acos.fun`，但改过壳之后页面可以访问外部 https 主机。于是
改一行代码不需要重装 APK：重新发布，游戏重启就更新。

## 地址分工（不要混用）

| 用途 | 地址 | 特性 |
|---|---|---|
| 索引 | `https://raw.githubusercontent.com/lssb/ef2mod/main/mod/mod.json` | 实时（GitHub 自己有几分钟缓存），`text/plain`，只能读 JSON |
| 载荷 | `https://cdn.jsdelivr.net/gh/lssb/ef2mod@<tag>/mod/` | 不可变、永久缓存、正确的 JS MIME |
| 兜底 | APK 内 `assets/www/ef2mod/` | 同源、离线可用 |

**不要用 `@main` 当载荷源。** jsDelivr 把「分支 → commit」的解析结果和文件缓存分开存，
`git push` 之后 purge 文件缓存，`@main` 仍然会连续几小时返回上一版；而新开的 tag 立刻可用
（实测：tag 冷启动 4 秒，`@main` 一直旧）。载荷必须走 tag。

## 版本规则

`mod.json` 里的 `version` 是严格递增的排序键（`YYYYMMDDHHMM`）。加载器：

1. 读索引和当前源的所有 `mod.json`，取**版本最大**的那个，只接受**严格更新**的（不回退）。
2. 校验 `game` 是否等于当前游戏版本（`/game-manifest.json`）；不等就不采纳——符号表是跟着
   游戏构建变的，版本对不上等于所有工具都失效。
3. 采纳前把 `files` 里每个文件 fetch 一遍（预热 CDN 边缘 + 确认整包已发布），有一个失败就
   不采纳。
4. `bases[0]` 指向自己的 tag，加载器用这个地址而不是读它的索引地址。

## 发布

```
node tools/publish.mjs --note "改了什么"
```

它做五件事：构建 `mod/`、提交、推 `main`、打 `v<version>` tag、轮询 tag 确认它真的返回这次
的 `sha`。最后一步不是装饰——tag 没推上去而 manifest 已经指过去，手机上会每次都回退到快照，
表现得就像「更新没生效」。

## 文件

- `mod/mod.json` — 版本、游戏版本、符号表、文件指纹
- `mod/ef2mod.js` — 入口，`install()` 逐个装工具，单个工具失败不影响其他
- `mod/ui-shell.js` — 面板与悬浮球
- `mod/status-panel.js` — 状态页（版本、源、符号数、更新检查）
- `mod/boot-*.js` — 四个工具的面板装配
- `mod/*-automation.js` — 自动化逻辑
