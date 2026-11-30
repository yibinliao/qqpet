# 歌手职业「当前无法进行这个操作」：根因定位与文案修复交付

> 结论：**不是大学音乐，也不是学历问题**。用户宠物 `music=31` 已达到歌手要求的「中学音乐」（31 分进入中学档，72 分才是大学档）；真正不满足的是 **等级 11 < 12、武力 377 < 1000、魅力 839 < 1500**。根因有两层：服务端 `job.startWork` 的 `not_available` 被渲染层统一折叠成泛化文案，且岗位说明把 `>=` 误写成「需要大于」。本次新增纯函数逐项解释缺项，并把等级文案修正为「需要达到」，不改变任何服务端判定。

- 时间线：tree `tree-8ef67af8189ae75c`；task `tests-red`（阶段一）、`implement`（阶段二）
- 范围：渲染层错误解释与岗位说明文案；未改服务端、协议/`CommandError`、存档与错误码
- 测试先行：阶段一先提交 6 个纯函数用例 + 3 个渲染层用例并确认红灯原因正确，阶段二实现后转绿

## 1. 结论：学历满足，缺等级/武力/魅力

歌手要求来自 `src/renderer/pet/data/goods.json` 的 `gs` 条目：`needLevel=12`、`useArtt={intel:1000,strong:1000,charm:1500}`、`education={music:31}`。服务端与渲染层均使用 `>=` 语义（`src/shared/pet-runtime/handlers-c.ts:56-62`）。

| 检查项 | 要求 | 用户实际 | 结果 |
|---|---|---|---|
| 等级 | 12 | 11 | **不满足** |
| 智力 | 1000 | 1030 | 满足 |
| 武力 | 1000 | 377 | **不满足** |
| 魅力 | 1500 | 839 | **不满足** |
| 学历（音乐） | 31（中学音乐） | 31 | 满足 |

学历档位由 `SCHOOLS` 决定：`0-9` 无学历、`10-30` 小学、`31-71` 中学、`72-167` 大学、`168+` 研究生。因此 `music=31` 是「中学音乐」而非「大学音乐」，学历项不应出现在缺项中。

## 2. 根因

1. **`not_available` 被泛化**：`src/renderer/pet/runtime-command.ts` 的 `ERROR_TEXT` 把所有 `not_available` 都映射为「当前无法进行这个操作」。`src/renderer/pet/jobs.ts` 的 runtime 分支只 dispatch `job.startWork`，不携带任何岗位上下文；服务端返回的具体原因（等级/属性/学历/健康/心情/忙碌）在弹窗里全部丢失。
2. **等级文案 off-by-one**：`describeWork` 写的是「需要大于 `${needLevel}` 级」，但实际检查是 `needLevel > level` 才拒绝，即 **>= 即满足**。等级 12 本应可工作，文案却暗示需要 13 级。
3. **健康/心情的边界**：服务端 `cannotStartActivity()` 对 `health !== 5` 与 `mood <= 0` 也返回 `not_available`，且在岗位检查之前。本次未把健康/心情纳入诊断：当岗位要求同时未满足时，弹窗会列出岗位缺项（真实但未必是第一阻断）；当岗位要求满足时回退泛化文案。`busy`/`paused`/`pet_dead` 有独立错误码与文案，不受影响。

## 3. 变更文件

| 文件 | 变更 |
|---|---|
| `src/renderer/pet/job-requirements.ts` | 新增纯函数 `unmetWorkReasons(job, pet, studyInfo, diplomaOf)`；仅 `import type`，运行时零依赖；顺序为等级 → charm/intel/strong → education 条目顺序；`needLevel`/`useArtt`/`education` 缺省时安全跳过，不修改入参 |
| `src/renderer/pet/runtime-command.ts` | `dispatchRuntimeCommand` 的 options 增加可选 `errorText`；`emitCommandError` 支持非空字符串覆盖，rejected 与 duplicate+error 两条路径生效；调用 preload 前剥离 `errorText`，无 opId 时传 `{}`、有 opId 时传 `{ opId }` |
| `src/renderer/pet/jobs.ts` | 新增内部 `workRequirementText(g)`：读取 `save.petComputedlInfo.level`、`info.charm/intel/strong`、`save.studyInfo`，经 `diploma` 生成 `无法开始工作：…；…`；runtime 分支仅对 `not_available` 传入该 `errorText`；`describeWork` 的「需要大于」改为「需要达到」 |
| `scripts/tests/job-requirements.test.mjs` | 新增 6 个纯函数用例（用户真实数值、学历边界、等级/属性边界、全满足、顺序） |
| `scripts/tests/renderer-c6b.test.mjs` | 新增 3 个用例（`errorText` 覆盖与回退、`jobs.work` 接线与真实文案、`describeWork` 等级文案） |

未修改服务端、协议类型、存档结构或错误码；未新增 `not_available` 子码。

## 4. 真实文案样例

用户当前数据触发的新弹窗正文：

```text
无法开始工作：等级不足（当前11级，需要12级）；魅力不足（当前839，需要1500）；武力不足（当前377，需要1000）
```

- `music=31` 时**不含**「学历不足」；若 `music=30`，则学历项为「学历不足（当前小学音乐，需要中学音乐）」。
- 全部要求满足时回调返回 `undefined`，保留默认「当前无法进行这个操作」。
- 非 `not_available`（如 `busy`）仍返回 `undefined`，继续使用原有泛化文案。
- 岗位说明现在显示「需要达到12级~」。

## 5. 验证

| 命令 | 退出码 | 结果 |
|---|---|---|
| `node --experimental-strip-types --test scripts/tests/job-requirements.test.mjs` | 0 | 6 tests / 6 pass / 0 fail |
| `node --experimental-strip-types --test scripts/tests/renderer-c6b.test.mjs` | 0 | 23 tests / 23 pass / 0 fail |
| `npm run typecheck` | 0 | 四套 `tsc --noEmit` 通过 |
| `npm run test:compat` | 0 | 1244 tests / 1242 pass / 2 skipped / 0 fail（基线 1233 pass / 2 skipped，新增 9 个用例） |
| `npm run build` | 0 | Electron 主进程、preload、渲染层均打包成功 |
| `npm run check:docs` | 0 | 文档结构、索引、链接与代码引用通过 |

阶段一红灯证据（实现前）：

- `job-requirements.test.mjs`：`ERR_MODULE_NOT_FOUND`（模块尚不存在）。
- `renderer-c6b.test.mjs`：3 个新增用例失败，原因分别是「errorText 未覆盖默认文案」「jobs.work 未传 errorText options」「文案仍是需要大于」；既有 20 个用例保持通过。

独立验收（未参与实现的 verifier）：

- 逐行审查完整 diff 与未跟踪文件，确认变更集仅为 3 个 `src` 文件、2 个测试文件、1 份交付报告；未发现协议/服务端/存档/错误码变更。
- 独立复跑 6 项门禁全部 exit 0：两个定向测试 6/6、23/23；`typecheck`；`test:compat` 1242 pass / 2 skipped；`build`；`check:docs`。
- 真实 Electron（隔离 `QQPET_USER_DATA`，本地 runtime v2 与 server 共用 `handlers-c.ts:48-63`）点击「打工 → 歌手」：
  - 用户真实数值：弹窗正文精确为「无法开始工作：等级不足（当前11级，需要12级）；魅力不足（当前839，需要1500）；武力不足（当前377，需要1000）」，不含学历。
  - 学历反例 `music=30`：正文「无法开始工作：学历不足（当前小学音乐，需要中学音乐）」。
  - 全满足：无失败弹窗，投影 `activeOption.work=gs`。
- 证据：`.agent-reports/acceptance/2026-11-30-job-requirement-feedback-verification.md`；探针与截图 `tmp/reports/job-feedback-probe/`（`user-live-values-modal.png` 等 6 张）。

## 6. 残留风险

- **未安装到 `/Applications`**：本次只验证了仓库构建产物；要让已安装应用生效，需要重新打包/安装或刷新现有安装。
- **health/mood 的误归因边界**：见 §2 第 3 条；本次不处理，已在独立验收报告中记录。`busy`/`paused`/`pet_dead` 仍走各自错误码与文案。
- **仅覆盖 `job.startWork`**：其他命令的 `not_available` 仍走默认映射，未扩大范围。
- **`errorText` 不可进入 preload**：已在测试中断言 options 仅含 `opId`；若未来误把回调透传给 `assertCommandIpcInput`，IPC 会以未知字段拒绝。
- 无既有测试失败；`npm run build` 的 Vite 警告为仓库既有告警，不影响退出码。
