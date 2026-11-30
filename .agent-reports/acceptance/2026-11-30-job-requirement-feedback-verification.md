# 歌手职业要求提示修复：独立验收报告

> 结论：**PASS**。代码审查、六项门禁、真实 Electron 渲染进程的三个场景（用户真实数值、学历反例、全满足反例）全部通过，未发现阻塞缺陷。歌手实际要求的是「中学音乐」（`music >= 31`），不是大学音乐；用户失败的真实原因是等级 11 < 12、魅力 839 < 1500、武力 377 < 1000。旧的「当前无法进行这个操作」不是错误码层面的错，但没有信息量；「需要大于12级」的岗位说明确实错误（判定是 `>=`），已修正为「需要达到12级」。

- 验证者：独立 verifier，未参与实现。
- 审查基线：`main@47f47323` 工作区未提交改动；变更集为 3 个 `src` 文件、2 个测试文件、1 份交付报告。
- 验证方式：逐行审查完整 diff 与未跟踪文件；独立复跑全部门禁；使用 `playwright-core` 启动仓库构建产物，在隔离 `QQPET_USER_DATA` 中真实点击「打工 → 歌手」并读取弹窗 DOM 文本。
- 边界：未安装/修改 `/Applications/QQPet.app`，未读取或写入用户活数据目录，未读取凭据/生产数据，未执行 `git add/commit/checkout`。

## 1. 结论表

| 验证项 | 结论 | 关键证据 |
|---|---|---|
| 代码审查（变更集、服务端等价性、协议边界、legacy 不回退） | **PASS** | 见 §2；未发现无关改动或协议/服务端/存档/错误码变更 |
| 门禁独立复跑（6 条） | **PASS** | 全部 exit 0；见 §3 |
| 真实 GUI：用户真实数值场景 | **PASS** | 弹窗标题/正文精确匹配；见 §4.2 |
| 真实 GUI：学历反例（music=30） | **PASS** | 「学历不足（当前小学音乐，需要中学音乐）」；见 §4.3 |
| 真实 GUI：全满足反例 | **PASS** | 无失败弹窗，投影 `activeOption.work === "gs"`；见 §4.4 |
| doc-map 文档同步 | **PASS（无需更新）** | 9 条规则均未命中本次文件；`npm run check:docs` exit 0 |

## 2. 代码审查

### 2.1 变更集

`git diff --stat`：3 个已跟踪文件，195 行新增、8 行删除；未跟踪新增 3 个文件。

| 文件 | 性质 | 审查结论 |
|---|---|---|
| `src/renderer/pet/job-requirements.ts`（新增，37 行） | 纯函数解释缺项 | 只读、无 mutation、仅 `import type`，可在 Node 类型剥离下直接测试 |
| `src/renderer/pet/runtime-command.ts`（+15/-6） | 渲染层 `errorText` 覆盖 | 只改弹窗 `message`；命令结果、`commandSucceeded`、legacy 分支不变 |
| `src/renderer/pet/jobs.ts`（+16/-2） | runtime 打工接线 + 岗位说明文案 | 仅 runtime 分支新增 `errorText`；legacy 分支未改 |
| `scripts/tests/job-requirements.test.mjs`（新增，134 行） | 6 个纯函数用例 | 覆盖真实数值、边界、全满足、顺序 |
| `scripts/tests/renderer-c6b.test.mjs`（+164 行） | 3 个渲染层用例 | 仅新增用例，未改动既有 20 个用例 |
| `.agent-reports/acceptance/2026-11-30-job-requirement-feedback.md`（新增，76 行） | 实现交付报告 | 用于交叉核对，非验收结论本身 |

未发现服务端、协议/`CommandError`、存档结构、错误码、preload 契约或无关文件的改动。工作区另有 `audit/**`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` 及 2026-11-20/25 的历史报告等未跟踪文件，mtime 均早于本次改动（11-18 至 11-25），不属于本次变更集；本次变更的未跟踪文件精确为上述 3 个。

### 2.2 与服务端判定的等价性

服务端 `src/shared/pet-runtime/handlers-c.ts:48-63` 的 `startWork` 检查顺序为：等级（56 行）→ `useArtt` 属性（57-59 行）→ `education`（60-62 行），均为「`required > current` 才拒绝」，即 `>=` 满足。

| 检查项 | 服务端 | `unmetWorkReasons` | 等价性 |
|---|---|---|---|
| 等级 | `(needLevel ?? 0) > level` | `needLevel ?? 0 > pet.level` | 等价（含缺省 0） |
| 属性 | `(petInfo[stat] ?? 0) < required` 逐项 | `required > pet[key]`，缺省 requirement 为 0 | 等价（含缺省 0） |
| 学历 | `(studyInfo[subject] ?? 0) < required` | `required > (studyInfo[subject] ?? 0)` | 等价（含缺省 0） |
| mutation | 只在通过后写 `activeOption` | 纯读，无任何写入 | 无 mutation |

- 歌手数据在渲染层 `src/renderer/pet/data/goods.json` 与共享端 `src/shared/pet-runtime/content/goods.json` 的 `work._gs` 完全一致：`needLevel=12`、`useArtt={intel:1000,strong:1000,charm:1500}`、`education={music:31}`；24 个 work 条目逐项相等。
- 学历档位：`SCHOOLS` 为 `0-9` 无学历、`10-30` 小学、`31-71` 中学、`72-167` 大学、`168+` 研究生；`music=31` 即「中学音乐」，不是「大学音乐」（72 分才是大学档）。
- 属性文案顺序为「魅力 → 智力 → 武力」，与用户要求的展示顺序一致，且只列出不满足项；用户的数据下智力 1030 已满足，因此只出现魅力和武力。
- **非阻塞备注**：`job-requirements.ts:12-14` 注释写「in the order the server evaluates」，但服务端的 `Object.entries(useArtt)` 对歌手是 JSON 顺序 `intel → strong → charm`；服务端只返回一个 `not_available`，顺序不可观测，实际用户文案顺序正确。建议后续把注释改为「UI 展示顺序」即可，不影响行为，不阻塞。

### 2.3 runtime-command 的协议与回退边界

- `dispatchRuntimeCommand` 的 `options.errorText` 只传给 `emitCommandError`；`window.qqpet.command` 只收到 `{}` 或 `{ opId }`（`runtime-command.ts:64`），不会把渲染层回调送进 preload；类型契约 `src/preload/renderer-api.ts:27-30` 也只接受 `{ opId?: string }`。
- `emitCommandError` 仅在 `rejected`，以及 `duplicate` 且带 `error` 时调用；`applied`、`duplicate + applied` 不调用。覆盖值必须是「非 `undefined` 且非空字符串」，否则回退到原 `commandErrorText`，默认文案与错误码映射表未改。
- 返回值、`commandSucceeded`、legacy 模式（`runtimeCommandMode() === false` 时直接 `null`）均未改；新增用例对此有断言。
- 未发现协议/服务端/存档/错误码变更。

### 2.4 jobs 接线与 legacy 行为

- `jobs.ts:83` 仅把岗位说明从「需要大于 N 级」改为「需要达到 N 级」，与 `>=` 判定一致；全仓库已无其他「需要大于」实现（仅测试断言其不存在）。
- `jobs.ts:98-107` 的 `workRequirementText` 在拒绝时读取当前投影的 `save.petComputedlInfo.level`、`info.charm/intel/strong`、`save.studyInfo`，并通过 `diploma` 生成中文；`jobs.ts:110-118` runtime 分支只对 `not_available` 接入，`work()` 的 legacy 分支（`cannot()`、等级/属性/学历提示、`startTask`）未被改动。
- 真实 GUI 同时验证了「打开面板时显示需要达到12级~」与「点击后弹窗正文」，说明文案不是只活在单测里。
- **误归因边界（声明范围外，非本次缺陷）**：服务端 `cannotStartActivity` 对 `health !== 5`（生病）和 `mood <= 0` 也返回 `not_available`。runtime 分支不先做本地健康/心情检查，因此当宠物生病或心情为 0 且岗位要求也未满足时，弹窗会显示岗位缺项，而不是「生病/没有心情」；当岗位要求满足时则回退为泛化文案。`busy`、`paused`、`pet_dead` 走各自错误码，仍是泛化文案。交付报告第 2 节第 3 条 / 第 6 节把 health/mood 概括为「继续使用泛化文案」不够准确，建议后续补充说明；本次用户场景 health=5、mood=1000，不触发该边界。

### 2.5 doc-map

`docs/doc-map.json` 共 9 条规则（`src/main/**`、`src/preload/**`、`src/shared/**`、`server/**`、移动桥、构建、文档工具、小游戏等），没有规则覆盖 `src/renderer/pet/**` 或 `scripts/tests/**`。因此本次不命中任何 `require` 文档规则；`npm run check:docs` exit 0 进一步确认索引、链接、代码引用与死规则均正常，无需更新文档。

## 3. 门禁独立复跑

均在仓库根目录、Node v24.22.1 / npm 11.19.1 下执行；未修改任何文件来让门禁通过。

| # | 命令 | 退出码 | 关键摘要 |
|---|---|---|---|
| 1 | `node --experimental-strip-types --test scripts/tests/job-requirements.test.mjs` | 0 | tests 6 / pass 6 / fail 0 / skipped 0 |
| 2 | `node --experimental-strip-types --test scripts/tests/renderer-c6b.test.mjs` | 0 | tests 23 / pass 23 / fail 0 / skipped 0 |
| 3 | `npm run typecheck` | 0 | node/web/harmony/e2e 四套 `tsc --noEmit` 通过 |
| 4 | `npm run test:compat` | 0 | tests 1244 / suites 3 / pass 1242 / fail 0 / skipped 2 |
| 5 | `npm run build` | 0 | 主进程、preload、渲染层构建成功；仅有仓库既有 Vite 告警 |
| 6 | `npm run check:docs` | 0 | 文档结构、索引、链接与代码引用均有效 |

构建产物 `out/renderer/assets/main-Di2hVIgO.js` 同时含有「无法开始工作：」「需要达到」「学历不足」，不含「需要大于」，确认真实构建包含本次改动。

## 4. 真实 Electron GUI 验证

### 4.1 方法

- 探针：`tmp/reports/job-feedback-probe/probe.mjs`（临时材料，未改仓库既有脚本）；启动仓库根的真实 Electron，参数为 `--no-sandbox --disable-dev-shm-usage --disable-renderer-backgrounding --disable-background-timer-throttling --disable-backgrounding-occluded-windows`，环境含隔离 `QQPET_USER_DATA`、`QQPET_E2E_HIDE_WINDOWS=1`、`ELECTRON_DISABLE_SECURITY_WARNINGS=1`。
- 种子：每个 profile 用 `mkdtemp` 新建隔离目录，写入 legacy `save.json`（字段对齐 `src/shared/save-logic.ts` 的 `fresh()`），启动时自动迁移为 `save.v2.json`；`health=5`、`mood=1000`、`petBar=true`、`paused=false`、`hidden=false`、`activeOption` 全 null。
- 交互：在真实渲染进程中向 `#pet` 中心派发 `pointerdown` 显示工具栏，点击「打工」，点两次 `.toRight` 翻到第 3 页，定位 `.goodName` 为「歌手」的行，点击 `.goodItemIcon`，等待 `.windowView .msg` 读取 `textContent`。DOM 指针路径首次尝试即成功（`controlShown=true`），未使用 `window.__qqpetInput` 回退。
- 已确认每个 profile 的 `runtimeV2=true`、`storage.activeMode="local"`，且投影中的 level/music/属性与种子一致。

### 4.2 用户真实数值场景：PASS

种子：level 11、growth=`need(10)+1000`、intel 1030、strong 377、charm 839、music 31。

- 投影核对：`level=11`、`music=31`、`intel=1030`、`strong=377`、`charm=839`、`health=5`、`mood=1000`。
- 「歌手」行实际渲染文案（DOM 文本）：
  `夜空中最亮的星，就是我！~~ / 元宝：190 / 需要达到12级~ / 学历要求：中学音乐 / 属性要求： 魅力：1500 智力：1000 武力：1000 / 工作时长：30分钟 / 属性： 魅力+8 智力+5 武力+5`
- 弹窗标题：`操作失败`
- 弹窗正文（精确匹配）：

```text
无法开始工作：等级不足（当前11级，需要12级）；魅力不足（当前839，需要1500）；武力不足（当前377，需要1000）
```

- 正文不含「学历」；命令未生效，投影 `activeOption.work` 仍为 `null`。
- 证据：`tmp/reports/job-feedback-probe/screenshots/user-live-values-modal.png`（弹窗原文）、`tmp/reports/job-feedback-probe/screenshots/user-live-values-panel.png`（工具栏/面板画面；岗位说明文本见 `result.md`）、`tmp/reports/job-feedback-probe/result.md`。

### 4.3 学历反例：PASS

种子：level 12、music 30、intel 1000、strong 1000、charm 1500；其余同上。

- 弹窗标题：`操作失败`
- 弹窗正文（精确匹配）：

```text
无法开始工作：学历不足（当前小学音乐，需要中学音乐）
```

- 说明学历缺项仍能正确显示，且 31 分对应「中学音乐」而非「大学音乐」；命令未生效。
- 证据：`tmp/reports/job-feedback-probe/screenshots/education-missing-modal.png`、`tmp/reports/job-feedback-probe/result.md`。

### 4.4 全满足反例：PASS

种子：level 12、music 31、intel 1000、strong 1000、charm 1500；其余同上。

- 点击「歌手」后没有出现 `windowView` 失败弹窗；等待投影更新后 `activeOption.work === "gs"`。
- 说明服务端判定与渲染层解释一致：条件全部满足时命令真正生效，而不是被新的提示逻辑误拦截。
- 证据：`tmp/reports/job-feedback-probe/screenshots/all-met-applied.png`、`tmp/reports/job-feedback-probe/result.md`。

### 4.5 GUI 证据汇总

`tmp/reports/job-feedback-probe/result.json` 记录了每个 profile 的种子、投影、DOM 步骤、弹窗标题/正文、逐项 check 与错误；`tmp/reports/job-feedback-probe/gates.txt` 记录门禁摘要；`run.log` 记录探针运行输出。三个 profile 的 check 全部 PASS，错误列表为空。

## 5. 发现的问题与阻塞判断

**无阻塞问题。** 以下为非阻塞观察与残留风险：

1. `job-requirements.ts:12-14` 的代码注释把顺序描述为「服务端求值顺序」，实际服务端 `useArtt` 的 JSON 顺序是 intel/strong/charm，而渲染层按 UI 展示顺序 charm/intel/strong 输出。用户可见行为与需求一致，服务端错误码不可观测，建议仅修正注释。
2. 交付报告第 2 节第 3 条 / 第 6 节对 health/mood 的表述过于绝对：这两类阻断返回 `not_available`，在岗位要求也未满足时会被本次的缺项解释覆盖，可能出现「等级/属性不足」而非「生病/没有心情」的误归因；`busy/paused/pet_dead` 才是泛化文案。该边界不在本次声明范围内，不阻塞。
3. 弹窗数值来自渲染层当前投影，而不是服务端错误详情。真实 server/runtime 多设备场景下，如果本地投影落后于服务端权威数据，提示中的「当前值」可能短暂偏旧；本次本地 runtime v2 与 GUI 复现无法覆盖远端多设备时序。若要彻底消除，需要服务端返回结构化缺项或渲染层在拒绝后强制刷新投影。
4. 未安装/未修改 `/Applications/QQPet.app`；本次只验证仓库构建产物 `out/`。已安装应用需要重新打包/安装或刷新现有安装后才能生效。
5. 未连接真实服务器、未读取生产数据；但渲染层调用的是同一 `dispatchRuntimeCommand`，服务端和本地 runtime 都使用 `src/shared/pet-runtime/handlers-c.ts:48-63` 的同一 `startWork` 判定，因此判定等价性由共享代码保证。真实 GUI 的三个场景已覆盖本地 runtime v2 的完整 IPC→运行时→投影链路。

## 6. 对用户问题的明确回答

1. **歌手要求中学音乐还是大学音乐？** 要求「中学音乐」，数据为 `education.music >= 31`；31 分正好进入中学档，72 分才是大学档。
2. **用户为什么失败？** 等级 11 < 12、魅力 839 < 1500、武力 377 < 1000；智力 1030 已满足，`music=31` 也已满足。不是学历问题。
3. **文案是否错误？** 旧弹窗「当前无法进行这个操作」在错误码层面不算错，但把所有原因折叠成一句话，无法帮助用户；岗位说明「需要大于12级」确实错误（判定是 `>=`，12 级即可）。修复后的弹窗逐项列出真实缺项，岗位说明改为「需要达到12级」，与判定一致。

## 7. 证据索引

| 证据 | 路径 |
|---|---|
| 独立 GUI 探针脚本 | `tmp/reports/job-feedback-probe/probe.mjs` |
| 探针结构化结果 | `tmp/reports/job-feedback-probe/result.json` |
| 探针可读摘要 | `tmp/reports/job-feedback-probe/result.md` |
| 探针运行日志 | `tmp/reports/job-feedback-probe/run.log` |
| 门禁摘要 | `tmp/reports/job-feedback-probe/gates.txt` |
| 用户场景弹窗截图 | `tmp/reports/job-feedback-probe/screenshots/user-live-values-modal.png` |
| 用户场景岗位面板截图（岗位说明文本见 result.md） | `tmp/reports/job-feedback-probe/screenshots/user-live-values-panel.png` |
| 学历反例截图 | `tmp/reports/job-feedback-probe/screenshots/education-missing-modal.png` |
| 全满足反例截图 | `tmp/reports/job-feedback-probe/screenshots/all-met-applied.png` |
| 实现交付报告（只读交叉核对） | `.agent-reports/acceptance/2026-11-30-job-requirement-feedback.md` |
