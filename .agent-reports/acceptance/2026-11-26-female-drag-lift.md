# 雌性宠物拖动没有「拎起」动画：根因定位与修复交付

> 结论：**不是性别，是成长阶段**。拖动时「被拎起来」的动画只对成年体启用（`stage() === 'Adult'`，即 level ≥ 16），整条链里没有任何性别分支；成年两性都会播悬挂动画，蛋/幼年两性都只保持自己的站姿。用户实测的雌性宠物是 **10 级（Kid）**，因此看不到拎起动画——这是既有设计而非缺陷。调查中另外发现并已修复一个**真实缺陷**：那套悬挂动画的美术是雄性配色（红围巾），成年雌性被拖动时会变成雄性外观。修复曾因「围巾有第二个色槽被误判成舌头」而漏改脖子段，经第二轮返修后已双色槽全部换色：头顶/侧面带为雌性暗部紫、脖子/胸前段与垂尾为雌性主色浅粉；GG 与蛋/幼年行为逐像素不变。

- 仓库：`/Users/ccreater/Desktop/work/qqpet`（`main`）。修复分支 `fix/female-drag-lift` @ `516fa4e3`，已按合并门禁合入 `main`：merge commit `a8113a61`，未 push
- 时间线：tree `tree-6b28f8cf42e8cc29`（forensics / repro / root-cause / fix / verify / fix2「返修脖子色槽」/ verify2 全部完成）
- 看板：task-1（取证）、task-2（真实复现）、task-3（首次修复）、task-4（一轮验证）、task-5（返修）、task-6（二轮独立验证）

## 1. 结果

| 问题 | 结论 | 依据 |
|---|---|---|
| 为什么雄性有「被拎起」动画、雌性没有 | 与性别无关；唯一门槛是成长阶段。成年（level ≥ 16）两性都播拎起动画，蛋/幼年（level < 5 / 5–15）两性都不播 | 源码分支 + 真实 Electron 六组合实测（§2） |
| 为什么会出现「一雄一雌」的对照 | 切性别的入口是「重生为另一个性别」，它会清空存档并重生为蛋（`src/renderer/ui/setup.ts:186-195` → `resetPet` → `emptyEggSave`，`src/shared/pet-runtime/handlers-a.ts:145-155`）；对照时雌性实际是新生蛋/幼年 | 用户确认雌性 10 级 |
| 调查中发现的真实缺陷 | 共享 `pet/Action/drag.swf` 画的是雄性成年外观（红围巾、无粉蝴蝶结），成年雌性被拎起时变雄性 | 渲染取证 + 真机截图（§3.2） |
| 已实施的修复 | 成年雌性改播派生剪辑 `pet/Action/derived/MM-drag.swf`：围巾**两个色槽**——头顶/侧面带 `#C00B01` → 雌性暗部 `#C02BEC`，脖子/胸前段 `#FF3C2D` → 雌性主色 `#F097F9`；几何、帧数、姿态与源剪辑完全一致 | §4、§5 |

## 2. 现象判定：性别不成立，阶段成立

真实 Electron（隔离 `QQPET_USER_DATA`，legacy `save.json` 迁移为 `save.v2.json`，页面投影与磁盘 v2 文档双核对）六组合结论：

| 组合 | 请求的拎起剪辑 | 拖动表现 | 锚点 |
|---|---|---|---|
| GG-Adult（level 16） | `pet/Action/drag.swf` | 切悬挂拎起姿态，持续循环 | 0.50/0.55 → 0.58/0.30 |
| MM-Adult（level 16） | `pet/Action/derived/MM-drag.swf` | 同上（修复前为 `drag.swf` 雄性配色） | 同上 |
| GG / MM-Egg（level 1） | 无，仅各自 `Stand.swf` | 保持站姿待机 | 不变 |
| GG / MM-Kid（level 15） | 无，仅各自 `Stand.swf` | 保持站姿待机 | 不变 |

- Egg/Kid 并非「画面静止」：它们在播自己的 Stand 待机循环（相邻帧像素差 2%–4%），只是不切换姿态、不抬升锚点。
- 成人拎起动画是**循环**播放（0.3–12 s 采样一直在动，周期约 4.5 s），不是播一次就停帧。
- 操作：`node scripts/e2e/drag-lift-probe.mjs`（支持 `--only=<组合>`、`--timeline`、`PROBE_SKIP_BUILD=1`、`PROBE_HEADED=1`）。

## 3. 根因

### 3.1 代码路径（性别不参与）

- `src/renderer/main.ts:443` 只比较 `stage()`；`src/renderer/pet/level.ts:12` 的 `stageOf` 用 `level >= 16 ? 'Adult' : level >= 5 ? 'Kid' : 'Egg'`，等级由 `growth` 每次重算（`src/renderer/pet/store.ts:269`）。
- 成年分支的动画目标带显式 `opt`，`src/renderer/pet/machine.ts:81` 的 `p.opt ?? route(info.sex, …)` 被短路，`route()`/`info.sex` 根本不执行。
- 蛋/幼年走 `machine.play({ a: 'drag' })` → `src/renderer/pet/router.ts:58-64` 的 `drag: { name: 'Stand' }`；`variant(sex, stage, 'drag')` 在 `ACTIONS` 里没有 `drag` 键，恒为 `null`，最终落到各自 `Stand.swf`。
- 成人门槛的成长值：`need(15) = 32500`（`growth 32499` → level 15 Kid，`32500` → level 16 Adult）。

### 3.2 素材事实：一套「两个色槽」的围巾

`resources/pet/Action/drag.swf`：3539 B、sha256 `ae533c11…`、CWS/SWF7、140×140、12 fps、27 帧、8×`DefineShape3` + 9×`PlaceObject2`，**纯矢量、无位图、无脚本、无 sprite**——成年企鹅被拎住悬空、双脚离地下垂、睁眼/眯眼/张嘴挣扎的整身动画。

用「逐色替换 + 单帧渲染」把每个红色填充钉到具体部位（证据 `tmp/reports/drag-mm-fix/colour-*/drag-f07.png`）：

| 填充色 | 实际画的部位 | 处理 |
|---|---|---|
| `#C00B01` (192,11,1) | 头顶/侧面的围巾带（暗部） | → 雌性暗部 `#C02BEC` |
| `#FF3C2D` (255,60,45) | **脖子/胸前围巾段 + 胸前垂尾（主色）** | → 雌性主色 `#F097F9` |
| `#370000` (55,0,0) | 口腔内壁 | 保持不动 |
| `#FF0000` (255,0,0) | 舌头高光/舌尖 | 保持不动 |
| `#FF9538` / `#D76F31` | 喙、脚 | 保持不动 |

MM 成年站姿的围巾主色 `#F097F9`（560×560 渲染 6188 px）与暗部 `#C02BEC`（1343 px），两者共同构成雌性配色；GG 站姿对应 `#FF3C2D` / `#C00B01`。

其它素材事实：

- 原始素材里只有 GG 有 `motion/drag*101213.swf`（8 个），MM 一个都没有；且 Egg/Kid 目录下这些文件画的仍是成年体（不能按目录复用，参见 `src/renderer/pet/router.ts:117-118` 与 #43）。
- 仓库、`out/`、`dist/mac*`、已安装 `/Applications/QQPet.app` 的 `drag.swf` 与渲染层分支一致，不存在「打包产物缺动画」或「旧构建没有该分支」的解释。

## 4. 修复设计

1. **派生美术，不改原文件**：`scripts/derive-mm-drag.mjs` 解析 SWF `DefineShape3` 的 solid fill，按双色槽映射写出 `resources/pet/Action/derived/MM-drag.swf`（3721 B，sha256 `80f2ba8c…`）。脚本每次运行会重读 `resources/pet/Action/MM/Adult/peaceful/Stand.swf`，要求两个目标色都存在于其 fill 集合、两个源色都不存在，否则拒绝写出（fail-closed）；结构若出现 sprite/位图/脚本/morph 也显式报错。
   - 输出用未压缩 FWS，保证跨 Node/zlib 逐字节可复现（+182 B），`--check` 可在提交前/CI 检出漂移。
   - `derived/` 不在 `scripts/import-assets.mjs` 从原始 asar 提取的路径内，重跑导入不会误删。
2. **路由放数据层，不写死 URL**：`src/renderer/pet/router.ts` 的 `ActionData` 新增必填 `lift` 字段（GG `'drag'`、MM `'derived/MM-drag'`），导出 `dragUrl(sex)`；`src/renderer/main.ts` 的 Adult 分支只接线，Egg/Kid 分支与 `align({dx: size*0.58, dy: size*0.30})` 完全未变，因此不存在把成年美术套到幼年的风险（#43 类）。
3. **测试先行**：先改 `scripts/tests/pet-drag.test.mjs` 拿红灯，再实现到绿。断言覆盖：按性别取剪辑且文件存在、派生文件逐字节漂移守卫、派生文件不含两种围巾红且含两种雌性色、`#FF0000`/`#370000` 出现次数与源文件一致（防止误把口腔/舌头改色）。
4. **第一轮返修（用户实测打回）**：首版只换了 `#C00B01` 一个色槽，误以为 `#FF3C2D` 是舌头专用色，结果脖子/胸前围巾段仍是红色。第二轮改为双色槽映射后，全帧「口腔豁免区外围巾红像素」由 6846 降为 **0**，而口腔 `#370000`(2933 px) 与舌 `#FF0000`(460 px) 计数与源完全一致。

## 5. 验证证据

| 命令 | 退出码 | 说明 |
|---|---|---|
| `node scripts/derive-mm-drag.mjs --check` | 0 | up to date（3721 B；`#c00b01 -> #c02bec x3, #ff3c2d -> #f097f9 x3`） |
| `npm run typecheck` | 0 | 四套 tsc |
| `npm run test:compat` | 0 | 1235 tests / 1233 pass / 2 skipped |
| `npm run build` | 0 | Electron 主进程/preload/渲染层 |
| `npm run check:docs` | 0 | 文档门禁 |
| `node scripts/e2e/drag-lift-probe.mjs`（全 6 组合） | 0 | Adult 两性=是、Egg/Kid 两性=否，结论自洽 |
| `node --experimental-strip-types --test scripts/tests/pet-drag.test.mjs` | 0 | 57/57 |

**逐帧区域判据**（7 种去重画面，豁免区=源 `#370000`/`#FF0000` 像素并集外扩，判据 `r>110 && r>1.8g && r>1.4b` 并逐色排除橙色族 `#D76F31`/`#FF9538`）：

| 版本 | 豁免区外围巾红 | `#C00B01` | `#FF3C2D` | 口腔 `#370000` | 舌 `#FF0000` |
|---|---|---|---|---|---|
| 共享 GG 源剪辑 | 15429 | 6941 | 4617 | 2933 | 460 |
| 第一版（单色槽） | 6846 | 0 | 4617 | 2933 | 460 |
| **定稿（双色槽）** | **0** | 0 | 0 | **2933** | **460** |

- **独立验证（第二轮，verifier2 未参与实现）**：`tmp/reports/drag-verify/iteration-2/report.md` —— PASS。自写 SWF 解析（不 import 实现者函数）确认派生体与源仅 15 字节不同、恰为两色槽 ×3 个 shape；7 种状态逐状态「豁免区外红=0」（2180→0、3726→0、3726→0、2326→0、3726→0、2180→0、0→0）；每状态差分像素可 100% 解释为两条色槽替换（不可解释 0、最大残差 1.25/255）；脖子 4–6 倍放大图确认头顶紫带 / 脖子粉带与粉垂尾 / 嘴腔仍暗红 / 小舌尖仍亮红。
- **真机**：MM-Adult 拎起帧围巾 = 头顶带 `#C02BEC` 517 px + 脖子/垂尾 `#F097F9` 288 px，`#C00B01`/`#FF3C2D` 均为 0；GG-Adult 拎起帧与改动前基线**逐像素相同**；Egg/Kid 不请求拎起剪辑、锚点与基线逐位相同。
- **反向检查**：翻转派生文件 1 字节 → `--check` exit 1 并报 `is stale`；逐字节恢复后 sha256 回到 `80f2ba8c…`、`--check` 0。
- 证据目录：`tmp/reports/drag-forensics/`（取证）、`tmp/reports/drag-repro-before-change/`（改动前真机基线）、`tmp/reports/drag-mm-fix/`（逐色部位定位）、`tmp/reports/drag-mm-art/`（修复过程，`iteration-2/` 含脖子放大与逐帧表）、`tmp/reports/drag-verify/`（两轮独立验证）。`tmp/` 不提交。

## 6. 影响面与发布注意

- **桌面**：`resources/` 由 electron-builder 整树拷入 `Contents/Resources/pet`，新文件自动包含。
- **Android / iOS / HarmonyOS**：分别通过 gradle `assets.srcDirs(..., "../resources")`、`ios/build.sh` 的 `rsync resources/pet/`、`scripts/pack-harmony.mjs` 整树打包，新文件自动包含（本轮未跑移动端构建，见 §7）。
- **内容包（`scripts/pack-content.mjs`）**：用 `git ls-tree -r HEAD -- resources/pet` 枚举文件，因此 **`resources/pet/Action/derived/MM-drag.swf` 必须与代码同一个提交里 `git add`**，否则内容包（lite 安装/仅靠 pack 更新）会缺该剪辑。`resources/pet/**` 走 Git LFS（`.gitattributes` 已覆盖该路径）。
- **回退行为**：`src/main/content-pack.ts:331-339` 逐文件回退 bundle，旧内容包 + 新程序仍能命中 bundle 里的派生文件；若派生文件整体缺失，`pet-swf` 加载失败会保留旧画面并回落到 `normal`（不静默造画面）。

## 7. 遗留风险与未覆盖

1. **幼年期仍然没有拎起动画**（原样保留）：原始素材没有蛋/幼年的拎起美术，GG 的 `motion/drag*` 在 Egg/Kid 目录下画的也是成年体，直接复用会重演 #43。本轮按用户决定只修「成年雌性配色」；要让幼年期也有反馈，属于需要新美术的独立任务。
2. **蝴蝶结未加**：MM 站姿的蝴蝶结在多层 sprite 内、与围巾/头部共用 shape 与矩阵，跨 SWF 移植需要字符 ID 重映射与逐帧矩阵重写；朴素贴图试验（`tmp/reports/drag-mm-art/bow-experiment/`）风格不匹配。当前雌性拎起帧只有围巾配色正确，仍无蝴蝶结与睫毛。
3. 桌面真实系统光标分支（`setDragging` 跟随）未被自动化驱动；探针走 `window.__qqpetInput` 原生通道，`createPetInput` 之后路径相同。
4. 仅在 darwin arm64 + Electron 44.11.3 实测；未跑 android/harmony/ios web 构建与 `test:e2e`。
5. `scripts/e2e/drag-lift-probe.mjs` 是本次新增的开发期工具（未跟踪），每次运行会重建 `tmp/reports/drag-repro/screenshots`，并行跑会互相覆盖。

## 8. 复盘：为什么第一版会漏掉脖子

- **事实**：判断「哪些填充是围巾」时只用了「一个已知色值 + 一次局部检查」，把 `#FF3C2D` 归给了舌头（而舌头其实是 `#FF0000`，口腔是 `#370000`），于是脖子/胸前段与胸前垂尾整块留在红色。
- **验证机制上的缺陷**：第一轮验收的判据是「`#C00B01` 不存在」「舌头像素不变」——都是单点断言，天然无法发现「另一个色槽还是红」。放大图也只看了头顶区域。
- **已固化的对策**：① 派生断言升级为「两种围巾红都不得存在 + 口腔/舌颜色计数必须与源一致」；② 验收改为**区域判据**（口腔豁免区外的围巾红像素必须为 0，并逐帧列表），并要求 4 倍以上放大图肉眼确认；③ 定位新美术部位时用「逐色替换 + 单帧渲染」把每个填充钉到具体部位，而不是靠命名或直觉。

## 9. 文件清单（已随 `516fa4e3` 提交，LFS 指针 oid `80f2ba8c…`）

| 类型 | 路径 |
|---|---|
| 修改 | `src/renderer/pet/router.ts`（`ActionData.lift`、`dragUrl`） |
| 修改 | `src/renderer/main.ts`（Adult lift 用 `dragUrl(info.sex)`） |
| 修改 | `scripts/tests/pet-drag.test.mjs`（按性别断言、漂移守卫、色槽/口腔计数断言、双性别 Egg/Kid） |
| 新增 | `scripts/derive-mm-drag.mjs`（派生器 + `--check`，fail-closed） |
| 新增 | `resources/pet/Action/derived/MM-drag.swf`（3721 B，sha256 `80f2ba8c…`，LFS） |
| 新增（未跟踪工具） | `scripts/e2e/drag-lift-probe.mjs`（真机拖动取证） |

## 10. 复现命令

```bash
node scripts/derive-mm-drag.mjs --check            # 派生美术是否与生成器一致
npm run typecheck && npm run test:compat && npm run build
PROBE_SKIP_BUILD=1 node scripts/e2e/drag-lift-probe.mjs            # 六组合
PROBE_SKIP_BUILD=1 node scripts/e2e/drag-lift-probe.mjs --only=MM-Adult
```
