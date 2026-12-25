# LibreGene — 质粒编辑器

React 19 + Vite + Tauri v2 + Rust 桌面质粒编辑器。序列编辑器以 SVG 渲染为主，支持分段特征、引物、酶切标注、序列比对（ab1 色谱）、多序列比对和插件系统；默认输出增强型 GenBank（含颜色和引物注释），DNA/RNA 原生保存后缀为 `.libregene.gbk`，蛋白为 `.libregene.gpt`，MSA 为 `.msa.fa`/`.msa.fasta`。

**这是 Tauri v2 桌面应用，不要用浏览器测试，必须用 `npx tauri dev` 启动。**

## 开发命令

```bash
tmux new-session -d -s libregene 'npx tauri dev'   # 后台启动桌面应用
tmux attach -t libregene                            # 查看输出（Ctrl-B D 分离）
npx vite build                                      # 前端编译检查
npm run format                                      # Prettier（src/）
npm run lint                                        # ESLint（src/）
npm test                                            # 前端 vitest（src/__tests__/）

(cd backend && cargo test -p libregene-core --lib)                  # 单元测试
(cd backend && cargo test -p libregene-core --test roundtrip_test)  # 读写往返测试
(cd src-tauri && cargo build)                                       # 构建 Tauri 后端
```

`src-tauri` 不属于 `backend/` 的 Cargo workspace，须在其自身目录构建。

## Release 流程

push 到 master 时 CI（`.github/workflows/build.yml`）检查 `package.json` version 对应 tag `v<version>` 不存在则自动发 Release（macOS dmg、Windows msi/nsis、Linux 仅 Flatpak；manifest 在 `flatpak/`）。发布步骤：

1. bump `package.json` version（`tauri.conf.json` 引用它，无需另改）
2. 手写 `release-notes/v<version>.md`（缺失时 CI 回退为自动 notes）
3. 在仓库根目录运行 `npm run release:check` 并确保全部通过；该命令覆盖前端 format/lint/typecheck/test、布局性能预算和 build，以及 core check/test/Clippy、Tauri test/Clippy/build
4. 推送 `dev` 并创建到 `master` 的 PR，等待 PR 的完整 Build 平台矩阵通过后再将同一提交快进推送到 `master`；不要直接推送未经完整矩阵验证的发布提交到 `master`。发布 job 复用同一 SHA 的 PR 矩阵附件，不重复构建；merge/squash 产生新 SHA 时找不到对应附件，发布会失败

发布后 `homebrew-tap` 以本仓库 `homebrew/libregene.rb` 为唯一模板更新 `dl-li/homebrew-libregene`；`cloudflare-publish` 经 `scripts/publish-cloudflare.mjs` 上传安装包和 updater 签名到 R2，更新 `latest.json` 并 HTTPS 校验后才清理其他版本目录，GitHub 历史 Release 保留。所需 secrets、fork PR 的 updater 限制和 `workflow_dispatch` 补发规则以 `.github/workflows/build.yml` 与脚本为准。

**每次 release 后在本地跑 `cargo sweep --time 7`**（分别于 `src-tauri/` 和 `backend/` 目录执行），清理 `tauri dev` 重编译累积的陈旧中间文件和旧 hash 产物。

## 编码准则

### 通用

- **严禁擅自操作用户的电脑（最高优先级）**：未经用户当次明确许可，不得通过 CUA、AppleScript、系统事件或其他方式点击、输入、切换窗口、打开文件、控制应用或读取屏幕；不得以测试、复现或验证为由自行操作。
- **尽量不写注释**；必要时写简短注释说明 Why。
- 改完必须验证：前端 `npx vite build`，后端 `cargo test -p libregene-core --lib`，Rust 改动另跑 `cd src-tauri && cargo build`。
- **tauri dev 只监听 `src-tauri/`**：改 `backend/libregene-core` 需 `touch src-tauri/src/*.rs` 手动触发重编译。
- **Rust/后端改动改完直接重启 dev**：`tmux kill-session -t libregene && tmux new-session -d -s libregene 'npx tauri dev'`，无需询问。
- **禁止擅自用 MCP server（127.0.0.1:8766）驱动运行中的应用做测试/复现**，除非用户明确要求。
- **禁止擅自截屏/录屏**，除非用户明确要求。

### Bug 修复流程

1. 修复前 `git status` + `git log --oneline -5` 确认状态
2. **每修一个 Bug 单独提交一次**（`git add` 只含相关文件）
3. 提交前跑对应测试和构建；提交信息用英文：`fix: ...` / `refactor: ...`
4. 涉及 UI 的改动通过 tmux 中的 Tauri dev 日志确认启动与编译；需要实际操作界面时，必须另行获得用户当次明确许可

### 前端

- 全局与项目集合状态集中在 `App.jsx`；单项目文档状态由 `ProjectWorkspace`/`useProjectData` 管理，`SequenceEditor.jsx` 只管理 UI 状态；JSON 字段 camelCase。
- **分子类型模式**：`moleculeType`（`"dna"|"rna"|"protein"`，缺省 dna）决定编辑器形态；rna/protein 单链，插件用 `dnaOnly`/`rnaOnly`/`proteinOnly`/`notForProtein` 按类型过滤。只有匹配当前分子类型原生后缀的文件可直接 Save，其他来源格式一律 Save As。
- **插件机制**：编译期静态注册表在 `src/plugins/index.js`，无运行时动态加载。新插件放 `src/plugins/<id>/` 并注册，禁用时 sidebar/dialog/nav/window/track 等入口都须经 `pluginAvailable()` 消失。注册表钩子、对话框属性和导航接入方式以 `src/plugins/README.md` 为准，不在此重复。
- 带 `distributable: true` 的插件须目录自包含，不 import 注册表外的项目模块（React 除外），UI 原语走本地 `ui.jsx`，并提供 `manifest.json`/`README.md`；`src/plugins/example-plugin-*` 是参考实现。
- **序列编辑的乐观更新**：确认编辑的同一帧用 `adjustAnnotations` 平移/裁剪特征、用 `src/alignmentEdit.js` 调整比对、用 `src/derivedEdit.js` 平移酶切位点与引物结合位点并丢弃受影响项；无法保留的注释直接删除，等长替换不移动特征坐标。`update_sequence` 响应不含酶列表；仅当 `enzymesStale: true` 时，前端再经 `get_enzymes` 拉取权威列表，避免重型酶载荷阻塞画面更新。
- **行布局用可视单元流**（`buildStreamLayout`，`src/editor/alignmentLayout.js`）：模板列与比对插入槽位合成一条流，wrap 模式每行 `baseCpl` 个单元；坐标一律经 `rowOf`/`colOfAbs`/`colVis`/`colFromVis`/`colRuns`/`sp` 换算，**不要假设「每行固定 `gridCpl` 个模板列」或列与 x 线性对应**。
- **视图模式** `viewMode`（`'wrap'|'continuous'`，localStorage `viewMode`，View 菜单切换）：continuous 用 `visCpl = seqLen + insTotal + 1` 的单行退化流布局，编辑器容器（`editorScrollRef`）横向滚动，`visibleCols` 做横向虚拟化，特征和 read 标签按 `labelViewport` 钳位。顶部 `ContinuousOverview` 提供点击/拖拽导航；wrap 模式使用 `FeatureScrollbar`。

### 后端（Rust）

- **锁顺序**：`session_edit_log` 可在持有 `pm` 时获取，但持日志锁时不得再取 `pm`；`agent_tabs`/`workspace` 锁不得与 `pm` 同时持有（取前先 drop guard）。
- 重计算（酶/引物/比对）放 `spawn_blocking`；跨窗口项目数据同步走 `broadcast_project*`。`update_sequence` 的广播不向发起窗口重复回传整份工程，且载荷中的 `data` 与 `projectData[active]` 不重复同一份工程。
- 环状序列 region 用 `wrap_template_region` 拼接；空模板返回空，模运算后 `start == end` 表示完整环而非空切片。

### 主窗口与多项目

- 项目编辑只有主窗口 label `"main"`，多个项目以侧边栏标签共存。图谱使用辅助窗口 label `"map"`，通过 `active-project-changed` 和 `project-update` 同步当前项目，选区与特征打开操作经独立事件回传主窗口；主窗口关闭时同时关闭图谱窗口与 `plugin-*` 插件窗口。`active_id()` 只描述当前显示项目；**新的项目读写命令必须显式传 `projectId`，不得用 active 猜测调用目标**。
- 文件型项目 ID 以 `normalize_project_path` 规范化后的路径为基础（多记录 FASTA 另加 `#record-<index>`），避免相对路径/符号链接等别名重复打开同一文件。`ProjectManager` 为每个项目维护全局 `revision` 和模板 `template_revision`：所有 mutation 递增前者，单序列项目的序列/拓扑变化另递增后者；异步回写必须检查对应 revision。
- 同项目/同路径保存经 `do_save_file` 串行，保存只在 live revision 仍等于快照 revision 时清除 dirty；Tauri Save As 在同一后端流程中 rekey，MCP 导出到其他路径不清源项目 dirty。GBK/GPT 经同目录临时文件原子替换落盘。
- MCP `open_project` 不开窗口：加载文件或复用已打开项目，并通过 `AppState.agent_tabs` 记录项目编辑锁（列表条目带 `agentLocked: bool|null`）；该注册表不代表独立的标签类型。

## 核心模型约定

- **坐标分层**（非全局统一）：
  - **MCP 工具 + digest 渲染：1-based inclusive**（转换点：`mcp/support.rs` 的 `to1`/`from1`、`digest/range.rs` 的 `cut_flanks`/`cut_notation`）
  - **内部模型与 Tauri IPC：0-based inclusive**（`Feature.start/end`、`segments[]`；例外：`PrimerBindingSite.template_end` 为 0-based exclusive，数值等于 1-based 末端；`Enzyme.cut_index` 在 0-based cutIndex-1 与 cutIndex 之间）
  - **前端 UI 渲染与输入：1-based inclusive**，内部保持 0-based，只在边界转换（helper 在 `src/editorConstants.js`）
  - **GenBank 落盘/解析：1-based**（`gbk.rs::parse_location_string`；App 内用 `parse_location_string_0based`）；gb-io Range 是 0-based end-exclusive
- **分子类型 gate**：酶/引物 recompute、CDS translate 及 digest 的酶切/引物部分在非 DNA 跳过（`ProjectData::is_dna()`，空串视为 DNA）；digest 其余内容仍支持 RNA/protein。auto-annotation 例外（DNA 双通路，protein 按 aa 匹配，RNA 不支持）。
- **MSA 是独立项目模型**：`projectKind: "msa"` 时使用 `msaRows[].sequence`（无 gap 原始序列）与 `alignedSequence`（有效比对时等长），不得复用 Sanger 的模板/read `Alignment`；`msaAligned` 表示当前 aligned 数据有效。`.msa.fa/.msa.fasta` 默认进入 MSA，有效比对保存时保留 gap，导出 ungapped FASTA 不改变项目 dirty。MUSCLE 5.3 经 sidecar 子进程运行，输出可能重排，必须按名称+原始序列映射回稳定 row ID；参考行只是显示/统计基准，不是模板坐标。
- **Document / Derived 分层**：`ProjectDocument` 只保存用户拥有的文档内容（剥离酶切结果、引物结合位点和特征翻译），用于 Session Edit Log、undo/redo 与 rollback；`ProjectData.derived` 保存派生酶切缓存及 `templateRevision`，模板变更时失效，重计算 CAS 成功后刷新，IPC 仍保持原 `enzymes` 字段形状。仅 CDS 的 `Feature.translation` 由当前 DNA 按编码链 5'→3' 重算，mRNA 与其他特征不生成翻译；导入的 `/translation` 仅保留在 qualifiers 供参考（MCP 暴露为 `sourceTranslation`），不参与计算，GBK/GPT 写出时省略 translation 限定词。
- **甲基化设置是用户级运行设置**：`ProjectData` 中的 `methylation_*` 仅作当前酶切计算输入，不写 GenBank、不标 dirty、不进 Session Edit Log；保存时剥离旧 `methylation:` KEYWORDS，Agent 锁定项目也允许同步。
- **跨原点特征**：segments 按 join 顺序存储，多段以后段 `start` < 前段 `start` 识别跨原点，单段也可 `start > end`；`selStart > selEnd` 表示跨原点选区（渲染/复制支持，replace/delete/paste 不支持）。
- **特征 ID 持久化与唯一性**：特征名称允许重复，但同一项目内特征 ID 必须唯一；GBK/GPT 写出时保存 `/libregene_feature_id`，解析优先恢复原 ID，无该限定词的外来文件以名称+起点生成初始 ID。解析、装载或合并遇到重复/空 ID 时保留首个可用 ID，后续冲突项按 `_2`、`_3`… 添加确定性后缀。
- **特征自动显示色**：无显式颜色的特征由 `file_io/color.rs` 按名称哈希生成确定性的低饱和显示色，以 `libregene_automatic_color` qualifier 标记；重命名时更新，手动选色后取消标记。自动色只用于显示和内存模型，GBK/GPT 写出时省略其颜色 note（反向链仍保留 `direction: LEFT`）。
- **特征自由注释**：可选的 `/libregene_note` 在 `Feature.qualifiers` 中保存原始纯文本（支持换行，每个特征至多一条）；GBK/GPT 落盘时用 `file_io/feature_note.rs` 做可逆百分号编码，解析时去除物理换行并解码。
- **比对模型不变量**：段/插入按 read 自身 5'→3' 顺序走一遍必须精确重建 `Alignment.seq`（后端 `left_align_indels`/`anchor_loose_ends` 守护），同一模板列最多一个插入条目。序列编辑后由 `align::realign_project` 重算，**必须由 strand 反推原始取向的 read**，因为存盘的 `Alignment.seq` 已是显示取向。分发构建仅含 `snapgene`；`blast`/`smith-waterman` 由 `legacy-aligners` feature 保留且默认不编译，旧算法标记自动迁移为 `snapgene`。重开按保存算法和原始取向重算；编辑瞬间前端先用 `adjustAlignmentsForEdit` 本地搬移模型。
- **质量感知比对**：AB1 `PCON` 解析为逐碱基 Phred（无有效质量值则为 `None`），`Alignment.quality` 与显示取向的 `seq` 等长同向，GBK 以 `/libregene_align_quality` 的 Phred+33 保存，负链重建原始 read 时同步反转。Seed-and-Extend 在 20 bp 窗口均值达 Q20 的可信核心内取种子并修剪低质量边界，端区仍允许局部延伸；整条 read 没有 Q20 窗口时回退到不屏蔽。
- **BlastN full-length 快速路径必须返回最优解（仅 `legacy-aligners`）**：trace 打包「胜出状态+延伸位」、回溯按状态机走；旋转候选覆盖整条模板取样（`tests/full_length_path_test.rs` 守护）。
- ab1 trace 不进 `ProjectData` 序列化，只记 `tracePath`（GBK 中相对 GBK 文件目录存储），前端经 `get_chromatogram` 懒加载；反向链 read 的峰图由 `orientChromatogram` 做 rev-comp 后显示。
- **链级文字颜色**（`textColorsTop/Bottom`，内部 0-based inclusive，未覆盖位置为默认色，bottom 仅 DNA）：GBK 用全序列 `misc_feature` 载体和 `/libregene_textcolor_{top,bottom}` 保存 1-based RLE；写前经 `strand_colors::canonicalize` clamp、后写覆盖、排序并合并相邻同色段。SnapGene `.dna` block 0x14 `<StrandColors>` 也可解析。前端 `src/editor/textColors.js` 负责显示色板映射、颜色分段和编辑平移；序列编辑时前端与 MCP 必须同步调整颜色区间，历史统一经 `ProjectDocument` 恢复。
- **Session Edit Log / 统一历史**（`src-tauri/src/session_log.rs`）：按项目只在内存记录本次打开期间的修改（最多 100 条），在 changed-project broadcast 统一生成摘要；用户窗口 source 标 `user`，MCP 的无窗口 source 标 `agent`。普通 sequence 与 MSA 的 undo/redo 共用同一游标和 `ProjectDocument` 历史，可跨保存点，恢复后按 revision 重算派生数据；批量导入通过 `recordHistory=false` 跳过中间日志，最后一步记录整批变更。保存成功保留旧条目并标 `saved`，Save As rekey 保留日志，关闭项目或退出才丢弃，绝不写入序列文件。`rollback_session_edit` 仅接受未保存条目，恢复其之前的 Document 并截断该条及后续未保存日志；日志坐标摘要为 1-based inclusive。

## MCP（嵌入式 server，`src-tauri/src/mcp/`）

- 进程内 Streamable HTTP，默认绑定 `127.0.0.1:8766`（仅回环，端口可配置）；`Host` 必须严格等于 `127.0.0.1:<port>`，`requireAuth`（默认开）时需 `Authorization: Bearer <token>`（存 `<app_config_dir>/mcp_auth_token`）。与前端共享 `AppState`，项目 mutation 走 `crate::do_*` 内核，共享 recompute/dirty/broadcast 路径。
- **MCP 项目自动锁定**：`open_project` 加载或复用项目并锁定；任何按 `projectId` 成功解析项目的 MCP 工具都会自动锁定该项目。用户可经前端 `set_agent_tab_locked` 解锁，下一次针对该项目的调用会重新锁定。
- **Workspace（序列暂存区）**：纯内存、用户不可见（`AppState.workspace`）；`add_to_workspace` 的片段带 `source_project`，随来源项目关闭而移除，主窗口 CloseRequested 时全清。打开的项目是隐式成员，现场算 hash 动态合并；序列输入接受 workspace hash `"fwd7"` 或 `"fwd7/rev7"`，fwd↔rev 对调表示反向互补且注释随之翻转；同一 hash 匹配多个来源时直接拒绝。
- **约定**：参数与响应字段 camelCase，坐标 1-based inclusive；统一响应信封 `{ok, message, ...}`，`ok: false` 是业务拒绝，寻址/门控/内部错误走 MCP 协议错误。结构化数组/对象是主要结果，`text` 仅作可选补充；工具描述统一引导 Agent 用文件传序列。`update_features` 是唯一的特征注释编辑工具，整批原子提交；`find_orfs` 只读。序列/项目文件只写开放明文格式，SnapGene `.dna/.rna/.prot` 只读；`render_map` 另输出 JPG。**工具参数与行为细节以 `mcp/mod.rs` 工具描述为准，不在此重复。**
- 序列、特征和引物编辑成功后，在 broadcast 之后按实际变更位置 emit `agent-mutation-focus`（`{projectId, start, end, kind}`，0-based inclusive，kind = sequence/feature/primer，`payload.rs::emit_mutation_focus`），agentLocked 的窗口据此自动滚动并选中变更区域。
- **测试**：`src-tauri` 内 `cargo test --lib` 覆盖 MCP 启停/鉴权/项目自动锁定/各工具正反例。

### 功能 MCP 适配清单

**新增/修改功能时**：已适配 MCP 的功能无需登记（以 `mcp/mod.rs` 工具清单为准）；**仍需记录未适配的功能及原因，后续不考虑补做适配。**

- 编辑器字体大小档位：纯前端显示偏好（`localStorage` 的 `editorFontScale`），不属于项目内容，MCP 不暴露。
