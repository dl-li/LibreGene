# LibreGene — 质粒编辑器

React 19 + Vite + Tauri v2 + Rust 桌面质粒编辑器。纯 SVG 渲染，支持分段特征、引物、酶切标注、序列比对（ab1 色谱）、插件系统；默认输出增强型 GenBank（含颜色和引物注释），DNA/RNA 原生保存后缀为 `.libregene.gbk`，蛋白为 `.libregene.gpt`。

**这是 Tauri v2 桌面应用，不要用浏览器测试，必须用 `npx tauri dev` 启动。**

## 开发命令

```bash
tmux new-session -d -s libregene 'npx tauri dev'   # 后台启动桌面应用
tmux attach -t libregene                            # 查看输出（Ctrl-B D 分离）
npx vite build                 # 前端编译检查
npm run format / lint          # Prettier / ESLint（src/）
npm test                       # 前端 vitest（src/__tests__/）

cd backend
cargo test -p libregene-core --lib                  # 单元测试
cargo test -p libregene-core --test roundtrip_test  # 读写往返测试
cd src-tauri && cargo build     # 构建 Tauri 后端（须在 src-tauri 目录执行；backend workspace 根跑 cargo build -p LibreGene 会报 package 不匹配）
```

HTTP API：`libregene serve`，前缀 `http://127.0.0.1:8765`，见 `src/api.js`。

## Release 流程

push 到 master 时 CI（`.github/workflows/build.yml`）检查 `package.json` version 对应 tag `v<version>` 不存在则自动发 Release（macOS dmg、Windows msi/nsis、Linux 仅 Flatpak；manifest 在 `flatpak/`）。发布步骤：

1. bump `package.json` version（`tauri.conf.json` 引用它，无需另改）
2. 手写 `release-notes/v<version>.md`（缺失时 CI 回退为自动 notes）
3. 在仓库根目录运行 `npm run release:check` 并确保全部通过；该命令覆盖前端 format/lint/typecheck/test/build、core check/test/Clippy、Tauri test/Clippy/build
4. 推送 `dev` 并创建到 `master` 的 PR，等待 PR 的完整 Build 平台矩阵通过后再将同一提交快进推送到 `master`；不要直接推送未经完整矩阵验证的发布提交到 `master`。发布 job 复用同一 SHA 的 PR 矩阵附件，不重复构建；merge/squash 产生新 SHA 时找不到对应附件，发布会失败

发布后 `homebrew-tap` job 用本仓库 `homebrew/libregene.rb` 模板（唯一事实来源，勿直接改 tap 仓库）更新 `dl-li/homebrew-libregene`（需 secret `HOMEBREW_TAP_TOKEN`）。

新 Release 创建后，`cloudflare-publish` job 将全部安装包和 Tauri updater 签名上传到 R2 bucket `libregene-releases` 的 `releases/v<version>/`，最后更新 `https://libregene.donglin.li/latest.json`，HTTPS 校验成功后清理其他版本目录；GitHub 历史 Release 不删除。需要 secrets `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_R2_ACCESS_KEY_ID`、`CLOUDFLARE_R2_SECRET_ACCESS_KEY`、`TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。外部 fork PR 不生成 updater 产物，正式发布必须包含全部签名。发布脚本为 `scripts/publish-cloudflare.mjs`，不得在清单更新和校验前清理旧版本。需要补发已存在的 Release 时，可手动运行 Build workflow（`workflow_dispatch`）并输入与 `package.json` 版本一致的 tag；只有 Cloudflare 发布 job 会执行。

**每次 release 后在本地跑 `cargo sweep --time 7`**（分别于 `src-tauri/` 和 `backend/` 目录执行）：`tauri dev` 反复重编译会在 `target/debug/deps/` 累积大量陈旧 `.rcgu.o` 中间文件和旧 hash 产物（曾积到 50G+），weekly release 是固定的清理时机。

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

- 状态集中在 `App.jsx`，`SequenceEditor.jsx` 只管理 UI 状态；JSON 字段 camelCase。
- **分子类型模式**：`moleculeType`（`"dna"|"rna"|"protein"`，缺省 dna）决定编辑器形态；rna/protein 单链、隐藏 DNA 专属插件（`dnaOnly`/`rnaOnly`）；`.rna/.prot/.dna` 只读、必须 Save As。
- **插件机制**：编译期静态注册表（`src/plugins/index.js`），无运行时动态加载；新插件放 `src/plugins/<id>/`（外部作者以 PR 形式提交，开发规范见 `src/plugins/README.md`），原有内置插件在 `src/plugins/builtin/`，`src/plugins/example-plugin-*` 是三个自包含的可分发示例。新插件须进注册表并可在设置页禁用（localStorage `disabledPlugins`，禁用时 sidebar/dialog/nav/window 入口全消失）。注册表钩子：`dialog`/`dialogLoader`（谓词 `dialogVisible`，重型对话框优先 `dialogLoader`，首次打开加载并保持挂载）、`window`（独立 Tauri 窗口，sidebar 项用 `windowKey` 打开，路由参数 `pluginWindow`，组件为 `window.component`）、`track`（`useLane(ctx)` + `render(ctx, lane)`，模板锚定的绘制必须经 ctx 的 `colVis`/`colRuns` 换算，不可假设列与 x 线性对应）、`featuresMenuItem`、`settingsField`。禁用/分子类型/dialogVisible 门控统一走 `pluginAvailable()`（`src/plugins/index.js`），sidebar/dialog/View 菜单/track/nav 菜单入口全部经它过滤；`featuresMenuItem`/`settingsField` 的状态由 `useSettings.js` 按注册表自动生成并持久化。带 `distributable: true` 的插件（目前为 `example-plugin-dotplot`、`example-plugin-gel`、`example-plugin-codon-table`）须目录自包含（不 import 注册表外的项目模块，UI 原语走本地 `ui.jsx`，宿主契约见目录内 `manifest.json`/`README.md`），Plugins 窗口中其余插件作为内置插件默认折叠。
- **序列编辑的乐观更新**：`features`（`adjustAnnotations`）、对比对（`src/alignmentEdit.js`）、酶切位点与引物结合位点（`src/derivedEdit.js`）在确认编辑的同一帧本地平移，落在编辑区间内的条目直接丢弃；`update_sequence` 响应**不含酶列表**（只带 `enzymesStale`），前端随后经 `get_enzymes` 拉取权威列表覆盖——酶载荷占整份工程的 ~99%，不能再阻塞画面更新。
- **行布局用可视单元流**（`buildStreamLayout`，`src/editor/alignmentLayout.js`）：模板列与比对插入槽位列合成一条流，每行 `baseCpl` 个单元；坐标一律经 `rowOf`/`colOfAbs`/`colVis`/`colFromVis`/`colRuns`/`sp` 换算，**不要再假设「每行固定 `gridCpl` 个模板列」**。
- **视图模式** `viewMode`（`'wrap'|'continuous'`，localStorage `viewMode`，View 菜单切换）：continuous = `visCpl = seqLen+insTotal+1` 的单行退化流布局 + 编辑器容器 div 横向滚动（`editorScrollRef`），顶部悬浮 ContinuousOverview（`src/components/ContinuousOverview.jsx`：无标签 LinearMap 拉伸至两端 + 黑色矩形视口指示，点击/拖拽导航；wrap 模式用右侧竖向 FeatureScrollbar），横向虚拟化走 `visibleCols`（流单元窗口）；特征标签强制 below 并按 `labelViewport` 钳位到视口边缘，比对 read 名称标签画在 read 起点。

### 后端（Rust）

- **锁顺序**：`session_edit_log` 可在持有 `pm` 时获取，但持日志锁时不得再取 `pm`；`agent_tabs`/`workspace` 锁不得与 `pm` 同时持有（取前先 drop guard）。
- 重计算（酶/引物/比对）放 `spawn_blocking`；所有 mutation 命令调用 `broadcast_project()` 同步主窗口工作区与图谱窗口；`update_sequence` 路径的广播不再向发起窗口回传整份工程（命令响应已携带），且广播载荷中 `data` 与 `projectData[active]` 不再重复同一份工程。
- 环状序列 region 用 `wrap_template_region` 拼接（`% tlen` 可能为 0 导致空切片）。

### 主窗口与多项目

- 项目编辑只有主窗口 label `"main"`，不提供“在另一个窗口中打开项目”；多个项目以侧边栏标签共存。图谱使用辅助窗口 label `"map"`，通过 `active-project-changed` 和 `project-update` 同步当前项目，选区与特征打开操作经独立事件回传主窗口；主窗口关闭时同时关闭图谱窗口与 `plugin-*` 插件窗口。`active_id()` 只用于显示当前项目，**项目读写命令必须显式传 `projectId`，不得用 active 猜测调用目标**。
- 文件型项目 ID 使用 `normalize_project_path` 规范化后的路径，避免相对路径/符号链接等别名重复打开同一文件。`ProjectManager` 为每个项目维护全局 `revision` 和模板 `template_revision`：所有 mutation 递增前者，序列/拓扑变化另递增后者；异步回写必须检查对应 revision。
- 同项目/同路径保存经 `do_save_file` 串行，保存只在 live revision 仍等于快照 revision 时清除 dirty；Tauri Save As 在同一后端流程中 rekey，MCP 导出到其他路径不清源项目 dirty。GBK/GPT 经同目录临时文件原子替换落盘。
- MCP `open_project` 不开窗口：加载文件或复用已打开项目，并通过 `AppState.agent_tabs` 记录项目编辑锁（列表条目带 `agentLocked: bool|null`）；该注册表不代表独立的标签类型。

## 核心模型约定

- **坐标分层**（非全局统一）：
  - **MCP 工具 + digest 渲染：1-based inclusive**（转换点：mcp.rs `to1`/`from1`、digest.rs `cut_flanks`/`cut_notation`）
  - **内部模型与 Tauri IPC：0-based inclusive**（`Feature.start/end`、`segments[]`；例外：`PrimerBindingSite.template_end` 为 0-based exclusive，数值等于 1-based 末端；`Enzyme.cut_index` 在 0-based cutIndex-1 与 cutIndex 之间）
  - **前端 UI 渲染与输入：1-based inclusive**，内部保持 0-based，只在边界转换（helper 在 `src/editorConstants.js`）
  - **GenBank 落盘/解析：1-based**（`gbk.rs::parse_location_string`；App 内用 `parse_location_string_0based`）；gb-io Range 是 0-based end-exclusive
- **分子类型 gate**：digest 渲染、酶/引物 recompute、translate 都按 `molecule_type` 分支，非 DNA 跳过（`ProjectData::is_dna()`，空串视为 DNA）；auto-annotation 例外（DNA 双通路，protein 按 aa 匹配，RNA 不支持）。
- **MSA 是独立项目模型**：`projectKind: "msa"` 时使用 `msaRows[].sequence`（无 gap 原始序列）与 `alignedSequence`（等长比对序列），不得复用 Sanger 的模板/read `Alignment`；`msaAligned` 表示当前 aligned 数据有效。`.msa.fa/.msa.fasta` 默认进入 MSA，保存保留 gap，导出 ungapped FASTA 不改变项目 dirty。MUSCLE 5.3 经 sidecar 子进程运行，输出可能重排，必须按名称+原始序列映射回稳定 row ID；参考行只是显示/统计基准，不是模板坐标。
- **Document / Derived 分层**：`ProjectDocument` 只保存用户拥有的文档内容（剥离酶切结果、引物结合位点和特征翻译），用于 Session Edit Log、undo/redo 与 rollback；`ProjectData.derived` 保存派生酶切缓存及 `templateRevision`，模板变更时失效，重计算 CAS 成功后刷新，IPC 仍保持原 `enzymes` 字段形状。仅 CDS 的 `Feature.translation` 由当前 DNA 从特征首碱基开始重算，mRNA 与其他特征不生成翻译；导入的 `/translation` 仅保留在 qualifiers 供参考（MCP 暴露为 `sourceTranslation`），不参与计算，GBK 写出时省略所有 translation 限定词。
- **甲基化设置是用户级运行设置**：`ProjectData` 中的 `methylation_*` 仅作当前酶切计算输入，不写 GenBank、不标 dirty、不进 Session Edit Log；保存时剥离旧 `methylation:` KEYWORDS，Agent 锁定项目也允许同步。
- **跨原点特征**：segments 按 join 顺序存储，后段 `start` < 前段 `start` 即跨原点；`selStart > selEnd` 表示跨原点选区（渲染/复制支持，replace/delete/paste 不支持）。
- **特征 ID 持久化与唯一性**：特征名称允许重复，但同一项目内特征 ID 必须唯一；GenBank/GenPept（`.gbk/.gpt`）写出时为每个特征保存 `/libregene_feature_id`，解析优先恢复原 ID（不随名称或坐标改变），无该限定词的外来文件仍以名称+起点生成初始 ID。解析、项目装载或合并遇到重复/空 ID 时，保留首个可用 ID，后续冲突项按 `_2`、`_3`… 添加确定性后缀。
- **特征自动显示色**：无显式颜色的特征由 `file_io/color.rs` 按名称哈希生成确定性的低饱和显示色；内部以 `libregene_automatic_color` qualifier 标记，重命名时随名称更新，手动选色后取消标记。自动色只用于显示和内存模型，GBK/GPT 写出时省略其颜色 note（反向链仍保留 `direction: LEFT`），不会写回文件。
- **特征自由注释**：可选的 `/libregene_note` 在 `Feature.qualifiers` 中保存原始纯文本（支持换行，每个特征至多一条，缺省不添加）；GBK/GPT 落盘时用 `file_io/feature_note.rs` 做可逆百分号编码，解析时去除物理换行并解码，避免引号、换行、百分号和 Unicode 破坏 GenBank 结构。
- **比对模型不变量**：段/插入按 read 自身 5'→3' 顺序走一遍必须精确重建 `Alignment.seq`（后端 `left_align_indels`/`anchor_loose_ends` 守护，`tests/align_model_test.rs`）；同一模板列最多一个插入条目；序列编辑后所有比对自动重算（`align::realign_project`），**重算必须由 strand 反推原始取向的 read**（存盘的 `Alignment.seq` 已是显示取向，直接回喂会翻转 strand、导致色谱镜像）；GBK 另存 `Alignment.algorithm`（分发构建仅含 `snapgene`：自适应精确种子链 + 局部 SW 精修，索引在批量重比对时复用；`blast`/`smith-waterman` 代码由 `legacy-aligners` feature 保留且默认不编译，旧算法标记自动迁移为 `snapgene`），重开按保存算法（legacy 标记按前述规则迁移）和原始取向重算；编辑瞬间前端先用 `src/alignmentEdit.js::adjustAlignmentsForEdit` 本地搬移模型防画面闪烁。
- **质量感知比对**：AB1 `PCON` 解析为逐碱基 Phred（无有效质量值则为 `None`），`Alignment.quality` 与显示取向的 `seq` 等长同向，GBK 以 `/libregene_align_quality` 的 Phred+33 保存并在负链重建原始 read 时同步反转。Seed-and-Extend 仅在 20 bp 窗口均值和边界碱基均达 Q20 的可信核心外屏蔽端部种子，端区仍允许局部延伸；整条 read 没有 Q20 窗口时回退到不屏蔽，避免误伤全低质量或非 Sanger read。
- **BlastN full-length 快速路径必须返回最优解（仅 `legacy-aligners`）**：trace 打包「胜出状态+延伸位」、回溯按状态机走；旋转候选覆盖整条模板取样（`tests/full_length_path_test.rs` 守护）。
- ab1 trace 不进 `ProjectData` 序列化，只记 `tracePath`（`.gbk` 中相对 .gbk 目录存储），前端经 `get_chromatogram` 懒加载；反向链 read 的峰图由 `orientChromatogram` 做 rev-comp 后显示。
- **链级文字颜色**（`textColorsTop/Bottom`，内部 0-based inclusive，未覆盖位置=默认色）：GBK 落盘为单个载体 `misc_feature`（全序列跨度，解析时凭限定词识别、不进 features）+ `/libregene_textcolor_{top,bottom}` = 1-based `start..end:#hex` RLE 列表；写前一律 `strand_colors::canonicalize`（clamp、后写覆盖先写、排序、相邻同色合并），bottom 仅 DNA；SnapGene `.dna` block 0x14 `<StrandColors>` 解析（0-based `start..end`、命名色→hex，`file_io/strand_colors.rs`）。渲染：`ProjectWorkspace` 先按 `highContrastTextColors` 经 `mapTextColorPalette` 双向映射两套预设色（仅显示，不改存储色值；自定义色不做色板映射），高对比度模式下 `resolveTextColor` 跳过 `ensureReadableColor`、保留文字原色，`SeqBgLayer`/`ComplementLayer` 再按颜色段切 MonoRun（`src/editor/textColors.js::splitByTextColor`）；编辑：选区右键 Text Color 菜单 → `set_text_colors` 命令（`do_set_text_colors`，`strand_colors::apply_text_color` 支持设置/清除/both）；序列编辑平移：前端 `adjustTextColorsForEdit` + `update_sequence` 携带调整后区间（ProjectDocument 历史统一恢复），MCP `edit_sequence` 走 `utils::adjust_text_colors_for_edit`。
- **Session Edit Log / 统一历史**（`src-tauri/src/session_log.rs`）：按项目只在内存记录本次打开期间的修改（最多 100 条），在 changed-project broadcast 统一生成摘要；用户窗口 source 标 `user`，MCP 的无窗口 source 标 `agent`。普通 sequence 与 MSA 的 `undo_project_edit`/`redo_project_edit` 共用同一游标和 `ProjectDocument` 历史，可跨保存点，恢复后按 revision 重算派生数据；批量导入通过 `recordHistory=false` 跳过中间日志，最后一步记录整批变更。保存成功保留旧条目并标 `saved`，Save As rekey 保留日志，关闭/退出才丢弃，绝不写入序列文件，与 SnapGene `.dna` History 无关。`rollback_session_edit` 是独立的 Session 回退操作，仅接受未保存条目，形成不可越过的回退边界，恢复其之前的 Document 并截断该条及后续未保存日志；日志坐标摘要为 1-based inclusive。

## MCP（嵌入式 server，`src-tauri/src/mcp/`）

- 进程内 Streamable HTTP，绑定 `127.0.0.1:8766`（仅回环）；`Host` 必须严格等于 `127.0.0.1:<port>`，`requireAuth`（默认开）时需 `Authorization: Bearer <token>`（存 `<app_config_dir>/mcp_auth_token`）。与前端共享 `AppState`，所有 mutation 走 `crate::do_*` 内核（同 recompute/dirty/broadcast 路径）。
- **MCP 项目自动锁定**：`open_project` = 加载或复用项目并锁定；任何按 `projectId` 成功解析项目的 MCP 工具都会自动锁定该项目（包括用户已打开的项目），不要求单独申请标签或复制文件；用户可经前端 `set_agent_tab_locked` 解锁，下一次针对该项目的调用会重新锁定。
- **Workspace（序列暂存区）**：纯内存、用户不可见（`AppState.workspace`，锁顺序同 `agent_tabs`）；`add_to_workspace` 的片段带 `source_project`，**随来源项目关闭（`do_delete_project`）而移除，主窗口 CloseRequested 视为所有文件关闭=全清**；打开的项目是隐式成员（现场算 hash 动态合并）；需要序列输入的工具接受 workspace hash `"fwd7"` 或 `"fwd7/rev7"`（fwd↔rev 对调 = 反向互补，注释随之翻转）；同一 hash 匹配多个项目/片段时直接拒绝，不得任意选择来源。
- **约定**（改工具时保持）：参数与响应字段一律 camelCase；坐标 1-based inclusive；统一响应信封 `{ok, message, ...}`，`ok: false` 是业务拒绝（寻址/门控/内部错误才走 MCP 协议错误）；工具描述统一引导 Agent 用文件传序列；结构化数组/对象是主要结果，`text` 仅作可选的人类可读补充（overview/region/update_features 由 `includeText` 开启）。`update_features` 是唯一的特征注释编辑工具，单批 1–256 个 create/update/delete 操作全成功才一次提交，失败项由 `failedOperation` 定位；`find_orfs` 只读，新增 ORF 注释也走该工具。输出仅支持开放明文格式，SnapGene `.dna/.rna/.prot` 只读。**工具参数与行为细节以 `mcp/mod.rs` 工具描述为准**，不在本文件重复。mutation 工具成功后在 broadcast 之后额外 emit `agent-mutation-focus`（`{projectId, start, end, kind}`，0-based inclusive，kind = sequence/feature/primer，`payload.rs::emit_mutation_focus`），agentLocked 的窗口据此自动滚动并选中变更区域（门控在前端 `ProjectWorkspace`）。
- **测试**：`src-tauri` 内 `cargo test --lib` 覆盖 MCP 启停/鉴权/项目自动锁定/各工具正反例。

### 功能 MCP 适配清单

**新增/修改功能时**：已适配 MCP 的功能无需登记（以 `mcp/mod.rs` 工具清单为准）；**未适配的必须在下方记原因**。

未适配（每项一句话记原因）：

- ROI、外观主题（跟随系统/浅色/深色）与视图/布局设置（layoutParams、show* 开关含 showDoubleStrand（双链+标尺）、alwaysExpand* 展开开关、酶切过滤器、酶切标签手写连字 enzymeLabelLigatures、特征标签位置、特征线宽 thickFeatureLines、highContrastTextColors）：UI 视图状态
- 引物隐藏/取消隐藏（`Primer.hidden`，右键菜单与 Primer Overview）：桌面显示状态，Agent 场景意义不大
- GC 含量轨道（`src/plugins/builtin/gcContent/`）：纯渲染
- 蛋白理化性质轨道（`src/plugins/builtin/proteinProperties/`，疏水/电荷/极性/体积/二级结构倾向 5 条）：纯渲染
- My Primers / My Enzymes 库：存 localStorage，后端不可见
- 酶 Provider 数据与筛选（`enzyme_providers.json`、`get_enzyme_providers`）：仅展示用，不进 recompute
- 编辑器背景水印、选区 badge 分子量：纯渲染（质粒图已由 `render_map` 输出独立 JPG；`backend/libregene-core/src/map.rs` 与前端 `MapView.jsx` 的布局几何需同步修改）
- 前端搜索 UI（名称匹配）：MCP 无搜索工具（序列/IUPAC 检索由 Agent 在导出文件上用脚本完成）
- MCP 项目解锁按钮/导航控制条：纯前端，锁定状态后端持有
- Tm 参数与引物分析设置：`design_primers` 已暴露浓度参数，其余为渲染层状态
- `add_alignment` 的 createdSites：未实现，改用 `edit_sequence` + `find_restriction_sites`
- 自动标注弹窗、新建序列弹窗、复制粘贴标注迁移、rnaFold 插件（WASM）、系统文件关联/拖放打开：纯前端/OS 集成
- Dotplot 插件（`src/plugins/example-plugin-dotplot/`）：纯前端渲染
- Digest and Run Gel 插件（`src/plugins/example-plugin-gel/`）：纯前端模拟渲染，酶切位点已由 `find_restriction_sites` 覆盖
- Codon Table 插件（`src/plugins/example-plugin-codon-table/`）：纯前端静态参考表与独立窗口，无项目数据操作
- 酶切概况对话框（`src/dialogs/DigestionOverviewDialog.jsx`）：只读汇总与编辑器定位 UI，酶切位点已由 `find_restriction_sites` 覆盖
- BLAST 插件（右键选区 → `blast_submit`）：交互式外网操作，Agent 场景意义不大
- 拓扑切换（`set_topology`，仅 DNA）：未暴露 MCP 工具
- 重设原点与交换 +/- 链（Tauri command `transform_sequence`）：桌面序列变换，未暴露 MCP 工具
- 特征 `/libregene_note` 编辑（Tauri command `update_feature_note`）：`update_features` 的 `notes` 对应普通 `/note`，自由注释限定词未暴露 MCP 工具
- SnapGene 历史快照（`src/plugins/builtin/snapgeneHistory/`，`get_snapgene_history`/`open_snapgene_snapshot`）：未暴露 MCP 工具
- ab1 色谱图显示（`src/chromatogram.js` 等）：纯前端渲染
- 链级文字颜色（`textColorsTop/Bottom`，Tauri command `set_text_colors`）：未暴露 MCP 工具（Agent 场景意义不大，与拓扑切换同列）
- 设为默认应用（`set_default_file_associations`）、用户配置/数据导入导出（`read_text_file` + `src/settingsTransfer.js`）：OS 集成与纯前端配置迁移
- 多序列比对项目（`projectKind: "msa"`，`src/msa/` 与 `commands/msa.rs`）：首版仅接入桌面 UI，独立行模型与 MUSCLE 子进程尚未映射到现有单序列 MCP 工具契约
- 统一 undo/redo（Tauri command `undo_project_edit`/`redo_project_edit`）：桌面历史操作，未暴露 MCP 工具；Agent 修改已进入同一 Session Log，可经 UI 回退
- 应用更新（Tauri updater、自动检查设置、侧边栏提醒）：应用分发与桌面 UI 状态，不属于项目数据操作
