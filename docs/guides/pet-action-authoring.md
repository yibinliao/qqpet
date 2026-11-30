# 新增宠物动作设计、实现与验收最佳实践

> 结论：在 `qqpet` 中新增专属动作，应以「复用上游 `Speak.swf` Frame-0 原生矢量部件 + 确定性 Node 脚本生成无压缩 `FWS v9` + Ruffle 0.6.0 全帧实测审核包」为标准管线；代码侧严格守住 `#43`（Egg/Kid 不画成年体）、`pet.ts` VM 沙盒测试约束与贴边窥视保护，交付前必须通过构建/类型/单测/全帧几何与 1× 剪影校验。

本指南沉淀自「KFC 疯狂星期四（`crazyThursday`）」动作（`scripts/generate-crazy-thursday.mjs`、`resources/pet/Action/derived/{GG,MM}-crazy-thursday.swf`）的完整研发、踩坑与视觉复核实践，适用于后续所有新增桌面宠物专属动作。

---

## 1. 美术与技术硬性基线（动笔前必核对）

所有新建成年体动作资产必须受以下仓库实测基线约束，禁止凭感觉猜测尺寸、锚点或配色：

| 维度 | 硬性规范 | 实测来源 / 依据 |
|---|---|---|
| 资产格式 | 纯矢量 Flash SWF，无压缩 `FWS v9`（0 位图、0 ActionScript） | `scripts/derive-mm-drag.mjs`、`scripts/generate-crazy-thursday.mjs`（保证跨 Node/zlib 字节确定性） |
| 存放目录 | `resources/pet/Action/derived/<SEX>-<action>.swf` | 与现有衍生资产 `derived/MM-drag.swf` 同构 |
| 舞台与帧率 | `140 × 140 px`（`2800 × 2800 twips`），`12 fps`（`83.33 ms/帧`） | `src/renderer/pet/machine.ts:43` 按 `1000 / 12 ms` 轮询，末帧自动回 `normal` |
| 实机显示尺寸 | 原舞台 `140 px`，1080p 成年体默认窗口 `164 px` | `src/shared/layout.ts:5`（`144 + 2 * Math.min(level, 10)`） |
| 脚底基线 / 中心 | 脚底基线 `y = 127.5 px`（渲染 `maxBottomY = 128 px`），水平中线 `x = 70.25 px` | Ruffle 0.6.0 实测 `GG/MM/Adult/peaceful/Stand.swf` F0 |
| 参考包围盒与重心 | GG：`bbox (38,63)-(103,128)`、`CoM (71.14, 98.27)`；MM：`bbox (38,52)-(102,128)`、`CoM (71.67, 95.77)` | 同上（MM 顶部含蝴蝶结） |
| 描边规范 | 角色与主道具外轮廓 `1.00 px #000000`（`20 twips`），内部细线 `0.75 px` | 提取自上游 `Speak.swf` / `Stand.swf` |
| 固有色板（Hex） | 羽色 `#000000` / 高光 `#636563`；肚皮与眼白 `#FFFFFF` / 暗部 `#CBCBCB`；喙与脚 `#FF9538` / `#D76F31`；口腔 `#9A2121` / 舌 `#FF3C2D`；GG 围巾 `#FF3C2D` / `#C00B01`；MM 围巾与蝴蝶结 `#F097F9` / `#C02BEC` | 直接取自上游矢量 FillStyle，严禁色偏 |

---

## 2. 推荐资产生产管线：原生刚体复用 + 确定性脚本

不要从零重绘企鹅本体。最高保真、最低漂移的做法是**程序化复用上游 Frame-0 矢量刚体**：

1. **提取上游 Frame-0 部件定义**：
   - `GG/Adult/peaceful/Speak.swf` 与 `MM/Adult/peaceful/Speak.swf` 在首个 `ShowFrame` 前干净地暴露了模块化部件定义（右脚、左脚、躯干、双翅、脖颈围巾、蝴蝶结、头部、默认双眼、闭合喙）。
   - 直接按原字节拷入新 SWF，可 100% 锁定原生体型比例、线条粗细与 GG/MM 固有配色，并天然消除首尾帧造型跳变。
2. **MM 蝴蝶结基线补偿（实测经验）**：
   - `MM/Adult/peaceful/Speak.swf` Frame 0 的蝴蝶结（`BASE.bow.ty = 63.1`）比 `MM/Adult/peaceful/Stand.swf` 高 `2.4 px`。
   - 生成时对 MM 施加 `BASE.bow.ty + 2.4` 补偿，可将 MM 首尾帧相对 `Stand.swf` 的重心偏差从 `~1.0 px` 压缩至 `0.09 px`。
3. **只重绘表情替换件与新道具**：
   - 使用 `DefineShape3`（带 RGBA）+ `DefineSprite` 构建新表情（如半眯眼、星星眼、张嘴喊话，MM 侧保留外眼角睫毛）及高辨识度道具。
   - 闭合填充路径统一按屏幕坐标系（`+Y` 向下）顺时针绕序（signed area > 0）写入 `FillStyle1`，避免 Ruffle 填充翻转或漏填。
4. **脚本必须内置两项工程护栏**：
   - `--check` 漂移守卫：重算产物并与磁盘 SWF 逐字节比对，供 CI 与单测防漂移。
   - `--source-dir <dir>` 与 fail-closed 检测：当仓库内 `resources/pet/**` 仍是 Git LFS 130 字节指针时，脚本必须立即报错并提示拉取 LFS 或传入 `--source-dir`，绝不生成空/坏 SWF。

---

## 3. 小尺寸桌宠表演设计与视觉避坑清单

桌面宠物在真实屏幕上只有 `140–164 px`，设计逻辑更接近**经典像素/徽章级喜剧动画**，而非高分辨率插画：

### 3.1 三幕节拍模板（以 48 帧 / 4.00 s 为参考）

1. **Act 1 · 起手（Anticipation，约 20%–25% 时长）**：
   - `F00` 必须与 `Stand.swf` F0 锁死（`0.00 px` 偏移），严禁起手第一帧就出现道具或位移。
   - 用 2–3 帧微表情反差（如警觉微提 + 狡黠半眯眼）引出情绪，再用 3–4 帧脚掌锁地深蹲挤压（如 `sy 0.85 / sx 1.13`）蓄力，最后 3–4 帧离地跃起、甩出核心道具。
2. **Act 2 · 爆发与读帧（Peak & Hold，约 50%–55% 时长）**：
   - **弹性过冲（Overshoot）**：爆发到位后给 2–3 帧阻尼回弹，让动作有“弹出来”的弹性重量感。
   - **主读帧停顿（Primary Hold）**：留足 **6–8 帧（0.50–0.67 s）** 稳定读帧；文字牌或核心笑点符号在读帧期内角度抖动限制在 `±1.5°` 内，确保用户一眼看清。
   - **中段动感表演 + 滞后跟随（Follow-through）**：通过 2 拍左右高频摇摆、交替踮脚、嘴型开合交替，道具相位滞后 `~0.65 rad` 产生鞭梢跟随感。
   - **二次定格读帧（Second Hold）**：收招前再留 5–6 帧干脆收稳，强化记忆点。
3. **Act 3 · 收招（Recovery，约 20%–25% 时长）**：
   - 道具在 3–4 帧内同步缩收退场（避免单帧硬切消失），角色平滑归中，表情切回常态。
   - 末 4–5 帧柔和落稳回弹，且**末帧必须与 `F00` 逐像素完全一致**，保证 `machine.ts` 播完自动切回 `Stand.swf` 无闪烁。

### 3.2 实拍迭代总结的四大视觉坑点

1. **剪影实体连接铁律（禁止“悬浮道具”）**：
   - *踩坑*：第一版中「V50」标语牌木签悬停在企鹅头顶上方，彩色看勉强凑合，但导出纯黑 Alpha 剪影后完全像悬空路牌。
   - *修正*：将木签底部锚点直接绑在举起的右翅尖，并把牌子深度置于右翅后一层（`DEPTH.SIGN < DEPTH.RWING`），让右翅在彩色和纯黑剪影中都“实握木签”，外轮廓瞬间成立。
2. **1× 小尺寸图形防歧义检查**：
   - *踩坑*：第一版全家桶徽章画了双圆眼镜 + 小三角胡子，在 `140 px` 下容易被误读成“小骷髅头”。
   - *修正*：改用高对比红白粗体几何 `K` + 经典黑领结，零歧义且食欲感强。任何标语文字（如 `V50`）必须采用粗体几何矢量路径（字高 `≥ 14 px`、笔画 `≥ 3 px`、深浅高对比底框），避免细字糊成噪点。
3. **落地道具严格守住脚底基线（`y = 127.5 px`）**：
   - *踩坑*：第一版全家桶底部弧线叠加 `1.0 px` 描边和地面阴影后探出局部坐标 `+2.0 px`，导致桶底落到 `y = 129.5 px`（低于企鹅脚底）。
   - *修正*：所有落地道具的几何、描边与接触阴影严格收在局部 `y <= 0.0`，挂到舞台 `y = 127.5` 后，全 48 帧 `maxBottomY` 精确齐平 `128 px`。
4. **全帧零贴边裁切（`edgePixels === 0`）**：
   - 爆发、摇摆和闪星特效最容易在最高点/最两侧擦边；所有关键帧与特效点位必须留出至少 `2–3 px` 安全边距，确保 48/48 帧 `edgePixels === 0`。

---

## 4. 代码最小侵入接入规范与隐藏陷阱

新增动作应遵循最小改动面原则，不扩充无关菜单或系统：

1. **动作路由（`src/renderer/pet/router.ts`）**：
   - 在 `ActionData` 中登记衍生路径（相对 `pet/Action/`，不含 `.swf`），并导出 `<action>Url(sex: Sex): string`。
   - **严守 `#43` 成长阶段不变量**：若新动作仅提供 Adult 资产，`route()` 必须在 `stage === 'Adult'` 时返回新动作，对 `Egg` / `Kid` 回退到本阶段原生 `speak`（`route(sex, stage, 'speak', mood)`），绝不能让蛋或幼年期画出成年体。
2. **行为接入（`src/renderer/pet/pet.ts`）的两大隐蔽陷阱**：
   - **陷阱 A：`scripts/tests/date-notice.test.mjs` 的 VM 沙盒切片**：该测试会抽取 `pet.ts` 中 `importBlockEnd` 到 `speak()` 结束之间的源码，在固定 `globals` 表中用 `node:vm` 执行。因此 **禁止在 `idle()` 至 `speak()` 区间内引用新增的外部模块导入**；判断逻辑应写成 `pet.ts` 内的局部纯函数（如 `isCrazyThursdayLine`），新导出的主动触发函数（如 `crazyThursday()`）统一写在 `speak()` 之后。
   - **陷阱 B：贴边窥视（peek）保护**：`speak()` 中必须将新动作纳入 `hideleft`/`hideright` 拦截判断（`action === 'speak' || action === 'play' || action === '<newAction>'`），否则贴边窄条状态下触发全身 SWF 会导致角色画出窗外。
3. **必备单元测试（`scripts/tests/<action>-action.test.mjs`）**：
   - 覆盖 `GG/MM × Adult/Kid/Egg × 4 种心情` 的路由断言（含 `#43` 校验）；
   - 解析生成 SWF 二进制头与 tag 表，断言 `FWS`、`140×140`、`12 fps`、总帧数、0 位图 tag（`6/20/21/35/36`）、0 脚本 tag（`12/82`）；
   - 断言姿态求值函数的首尾帧完全一致与三幕关键帧数学特征；
   - 在提供参考源目录时校验磁盘 SWF 与生成器逐字节一致。

---

## 5. 客观校验与视觉审核包流水线（Ruffle 0.6.0 实机闭环）

禁止仅靠代码自查或肉眼脑补，必须在真实 Chromium + `@ruffle-rs/ruffle@0.6.0` 下完成自动化客观校验，并生成集中审核目录（置于 `.gitignore` 的 `tmp/reports/<action>-review/`，绝不污染主分支）：

### 5.1 Ruffle 0.6.0 自动化采集的两大实测坑点

1. **严禁对 `Stand.swf` 剥离 AS3 `tag 82 (DoABC)`**：
   - `GG/Adult/peaceful/Stand.swf` 虽为 1 根帧 SWF，但 Frame 0 叠放了多个待机子剪辑，依赖 `tag 82`（AS3）隐藏备用剪辑。若帧切片器把 `tag 82` 过滤掉，抓出的 `Stand.swf` 基准图会出现双影重曝，直接污染洋葱皮对齐数据。
   - **正确做法**：`Stand.swf` 直接加载原文件抓取首帧；仅对无脚本纯矢量时间轴 SWF 使用单帧切片抓取逐帧画面。
2. **禁止固定 `sleep` 截帧，必须轮询像素非空并隐藏播放遮罩**：
   - 无头 Chromium + SwiftShader 下 Ruffle 首帧绘制耗时波动，固定等待易抓出空帧；应通过 `requestAnimationFrame` 轮询至 `opaquePx > 50` 再读取 `ImageData`。
   - 在 player 的 `shadowRoot` 注入 `#play-button, #overlay { display: none !important; opacity: 0 !important; }`（与 `src/renderer/swf/player.ts` 同款），避免暂停或切换时拍进橙色播放图标。

### 5.2 客观门禁指标（全部通过才可交付审核）

- **全帧完整度**：`emptyFrames = 0`，`clippedFrames (edgePixels > 0) = 0`。
- **基线齐平**：全帧 `maxBottomY <= 128 px`（与 `Stand.swf` 一致）。
- **首尾无缝衔接**：首帧 `F0` 与尾帧 `F_last` 相对 `Stand.swf` F0 的脚底偏移 `≤ 2.00 px`、重心偏移 `≤ 2.00 px`，且 `F0 === F_last`（100% 像素一致），面积缩放比在 `[0.97, 1.03]` 内。
- **实机循环闭环**：真实运行 `Stand.swf → 新动作 SWF → Stand.swf` 完整周期，`consoleErrors = []`，metadata 精确为 `140×140 @ 12 fps`。

### 5.3 视觉审核包标准 4 件套

集中输出至 `tmp/reports/<action>-review/`：

1. **带标注帧序列总表（`contact-sheet-{GG,MM}.png`）**：全帧网格，标注帧号、单帧时长、三幕分色条、`140×140` 虚线画布框、脚底基线与重心十字准星。
2. **洋葱皮对齐图（`onion-skin-alignment.png`）**：将 `Stand.swf` F0（青色）与新动作 `F0` / `F_last`（珊瑚红）半透明叠加，并打印实测脚底/重心像素差。
3. **纯黑 Alpha 剪影与 1× 实机图（`silhouettes-and-1x.png`）**：关键帧纯黑剪影对比原版 `Stand` / `Speak` 验证轮廓独立性，下方并列 `140 px` 与 `164 px` 浅/深桌面背景实机效果。
4. **实机动态对比页（`preview.html`）**：内置本地 `ruffle/` 与 `swf/`，以**统一主时钟**同时驱动 **1×（140 px）与 3×（420 px）** 循环播放 `idle → 新动作 → idle`，与仓库现有动作（`play/P2·P1` 或 `Speak`）严格同拍并排对比。

---

## 6. 交付前必跑验收命令

在 `qqpet` 仓库根目录依次执行以下门禁，全部退出码 `0` 后再交付人类审核：

```bash
# 1. 确定性 SWF 漂移守卫（未拉 LFS 时追加 --source-dir <ref-dir>）
node scripts/generate-<action>.mjs --check

# 2. 全量 TypeScript 类型检查与文档门禁
npm run typecheck
npm run check:docs

# 3. 动作契约与受影响回归测试
node --experimental-strip-types --test \
  scripts/tests/<action>-action.test.mjs \
  scripts/tests/action-variants.test.mjs \
  scripts/tests/date-notice.test.mjs \
  scripts/tests/festival-ui.test.mjs \
  scripts/tests/machine-recovery.test.mjs

# 4. Electron 主进程 / preload / 渲染层完整构建
npm run build
```
