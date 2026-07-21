# LogNote 架构核查报告

> 范围：lognote-tauri（Tauri v2 + Rust 后端 + WebView 前端，含 WASM 解析与遗留 Node 桥）
> 目标：围绕**性能、拓展性、架构解耦**三维度核查，给出可落地的优化项与取舍
> 日期：2026-07-19

---

## 一、现状架构概览（as-is）

**分层**

| 层 | 实现 | 职责 |
|----|------|------|
| 外壳 | Tauri v2（Rust，`src-tauri/`） | 进程管理、文件、事件分发 |
| 后端 A（权威） | `src-tauri/src/commands.rs` | adb/file/sim 数据源、进程/设备列表、自动保存 |
| 后端 B（回退） | `web/bridge/server.mjs`（Node + WebSocket） | 与后端 A **完全重复**的数据源逻辑，供纯 Web 运行 |
| 前端 | `web/app.js`（约 1000 行单文件 ES module） | 解析（WASM/JS）、渲染、过滤、双传输、UI、粒子 |
| 解析核心 | `web/wasm/`（来自 `rust/lognote-rust/crates/wasm`） | threadtime 行解析（WASM 绑定） |
| 协议 | Tauri 事件 `server-message` / WebSocket 帧 | 字符串约定的 `{t: line|lines|status|devices|processes|save_status}` |

**关键事实**
- 数据源逻辑（adb/file/sim、进程/设备列表、自动保存）在 **Rust 后端** 与 **Node 桥** 各实现一遍；协议在 **Rust emit / Node send / JS consume** 三处各自描述。
- 前端 `app.js` 通过 `IS_TAURI` 在 Tauri（invoke + listen）与 WebSocket 两条链路间切换，共用同一套 `onMessage` 派发。
- WASM 解析来自独立的 Cargo workspace（`rust/lognote-rust/`），其产物 `web/wasm/*` 为**手工拷贝**；同一解析逻辑在前端还有一份 JS 实现 `parseLineJs` 作为降级。
- `rust/` 目录实为上游 Android LogNote 仓库（gradle/Swing + Kotlin），含大量 `.o` 编译产物，与 Tauri 构建无依赖关系，只是被 vendored 进本仓库。
- `web/web/` 与 `dist/lognote-web` 是 `web/` 的**旧副本**（已确认文件大小不一致，属构建产物泄漏）。

---

## 二、核查发现（按影响排序）

| 编号 | 严重度 | 影响维度 | 问题 | 核心建议 |
|------|--------|----------|------|----------|
| F1 | 严重 | 解耦 / 拓展性 | 双后端逻辑重复 + 协议三处硬编码 | 统一为单一数据源后端（ADR-001） |
| F2 | 高 | 性能 | 无虚拟滚动，逐行建 DOM + 越界淘汰 | 引入虚拟列表/窗口化渲染（ADR-002） |
| F3 | 高 | 拓展性 | 前端单文件巨型模块，关注点混杂 | 按关注点拆 ES 模块 + Transport 接口 |
| F4 | 高 | 性能 / 内存 | `entries` 全量驻留 JS 堆（≤20000），过滤 O(n) | 数据模型与渲染解耦；环形缓冲/索引 |
| F5 | 中 | 性能 | 装饰性粒子背景常驻 rAF 争抢主线程 | 流式活跃时暂停 / 降级为 CSS |
| F6 | 中 | 安全 / 健壮性 | `csp:null` + Three.js 走 CDN | 设严格 CSP；本地打包或移除 CDN |
| F7 | 中 | 解耦 / 拓展性 | WASM 解析与 JS 解析重复且拷贝手工 | 解析单一真相源；或按"无架构宇航员"移除 WASM |
| F8 | 中 | 工程卫生 / 拓展性 | 上游仓库 vendored + 旧构建副本提交 | 隔离上游仓库；清理泄漏副本；明确构建链 |
| F9 | 低 | 可靠性 | 全局 Mutex + 命令线程 sleep + 无背压 | saver 归线程所有；评估事件背压上限 |
| F10 | 低 | 解耦 | 协议 stringly-typed 无 schema | Rust struct 单一导出（合并单后端后消解） |

### F1 · 双后端逻辑重复（最优先）
`src-tauri/src/commands.rs` 与 `web/bridge/server.mjs` 实现了**同一套** adb/file/sim 数据源、进程/设备列表、自动保存逻辑；`server-message` 协议的字段形状在 Rust、Node、JS 三处各自描述，仅靠注释约定。
**代价**：新增数据源（如蓝牙日志、iOS via libimobiledevice、目录监控）或调整 logcat 行为，必须在两份实现里同步改动并手动对齐协议，极易漂移；前端消费端也可能漏改而**静默失效**。
**建议**：确定一个**权威后端**。作为 Tauri 应用，应以 `src-tauri` 为唯一数据源；Node 桥仅作为"纯 Web 独立预览"的可选回退。若保留回退，把"数据源 + 协议"抽到**共享 crate**（编译到 native + wasm）或共享 TS 模块，使其成为单一真相源。若 Web 预览非硬性需求，**直接删除 Node 桥**，前端只走 Tauri——这是解耦收益最大的一步。

### F2 · 无虚拟滚动（性能天花板）
`liveAppend` 对每行 `buildRow` 后 `appendChild`，并在 `childElementCount > MAX_ROWS` 时逐行 `removeChild` 淘汰；过滤窗格每次过滤都全量扫描 `entries`（≤20000）重建。5000 DOM 行上限本质是一个**性能 hack**而非方案。
**代价**：高吞吐设备（数千行/秒）下 DOM 节点持续创建+销毁，触发布局抖动与 GC 压力；过滤/级别切换在大日志量时卡顿。
**建议**：引入虚拟列表/窗口化渲染（如 `@tanstack/virtual` 或自研可见区窗口）。数据模型（`entries`）与渲染彻底分离，仅渲染可见行。这是**性能杠杆最高**的一项——换来稳定帧率与近乎无界的日志容量。

### F3 · 前端单文件巨型模块（拓展性瓶颈）
`web/app.js` 约 1000 行，混合：解析、WASM 初始化、双窗格渲染、过滤引擎、双传输（Tauri/WS）、设备/进程选择器、主题、拖拽分栏、Modal、历史、localStorage、粒子。全局可变状态（`entries`、`query`、`activeLevels`…）。
**代价**：新增面板/过滤类型/传输方式都要改这一个文件；难以单测；新人上手成本高。
**建议**：拆分为 ES 模块——`transport/`（定义 `Transport` 接口，Tauri 与 WS 为两种实现）、`render/virtualList`、`filter/engine`、`state/store`、`ui/controls`。传输可插拔后，F1 的"删 Node 桥"只删一个实现文件。

### F4 · `entries` 全量驻留内存（性能/内存）
`entries` 上限 20000 个 JS 对象常驻堆；每次过滤 `O(n)` 全扫；尚无搜索索引。
**代价**：长会话内存随量增长，每次搜索/过滤成本线性上升，限制 timeline、跨量跳转、全量导出等后续功能。
**建议**：把数据模型从渲染解耦（与 F2 同源）；采用环形缓冲或热/冷分层（冷数据落盘+索引）；为搜索建轻量索引。

### F5 · 粒子背景常驻 rAF（性能反作用）
`initParticles` 常驻 WebGL/2D `requestAnimationFrame` 循环，与日志流式渲染争抢主线程与 GPU。对以高吞吐为卖点的工具，这是负收益。
**建议**：流式活跃时暂停粒子；或降级为静态 CSS 渐变；或设为可关闭项。

### F6 · CSP 关闭 + CDN 依赖（安全/健壮性）
`tauri.conf.json` 中 `"csp": null`；`index.html` 从 `cdnjs.cloudflare.com` 运行时加载 Three.js。
**代价**：无内容安全策略；离线环境粒子失效；引入外部运行时依赖与供应链面。桌面应用不应有运行时 CDN 依赖。
**建议**：配置严格 CSP；本地打包 Three.js（或移除）。

### F7 · WASM 解析与 JS 解析重复（收益存疑）
WASM 仅做 threadtime 行解析，而 `parseLineJs` 是其近等价 JS 重复；WASM 产物来自独立 workspace 手工拷贝，无自动化。
**代价**：解析逻辑两份，格式演进易漂移；维护打包/拷贝流程有成本，但当前收益边际（仅解析一行字符串）。
**建议**：若要保留 WASM，使其成为解析**唯一真相源**（删除 JS 重复），用构建脚本自动化拷贝，并把过滤也迁到 WASM；否则按"无架构宇航员"原则移除 WASM 以降低复杂度。当前倾向：**先 consolidation，再决定是否继续投入 WASM**。

### F8 · 工程卫生（仓库边界）
`rust/` 上游 Android 仓库（含 `.o` 产物）被 vendored 进 Tauri 仓库；`web/web/`、`dist/lognote-web` 为 `web/` 的旧副本泄漏进版本库；`package.json` 无前端构建/测试/lint 脚本。
**代价**：仓库膨胀、构建来源不清、易改错文件、CI/构建不可复现。
**建议**：上游仓库改为 git submodule 或移出；删除提交的构建副本（`web/web/`、`dist/lognote-web`）；明确前端构建流水线（至少 `npm run build` 负责拷贝 wasm/打包）。

### F9 · 并发与背压（可靠性）
`state.inner` 为单一全局 `Mutex<Inner>`；`stop_all` 在命令线程 `sleep(40ms)` 阻塞 Tauri 命令运行时；`LineBatcher` 每行锁 `saver` Mutex（单写线程本可避免）；前端无背压，极端速率下事件在 Tauri 事件通道堆积。
**建议**：`saver` 句柄归流式线程所有（仅状态上报时克隆）；停止逻辑改为无 sleep 的异步协作；评估事件背压上限（合并/丢弃）。

### F10 · 协议无 schema（解耦）
`server-message` 仅在注释中描述，Rust/Node/JS 各自硬编码；字段拼写错误静默失效。
**建议**：定义 Rust struct（serde）并单一导出；合并为单后端（F1）后此问题自然消解。至少补一份共享 `.d.ts`。

---

## 三、关键决策（ADR 草案）

### ADR-001：统一数据源后端（单一真相源）
- **状态**：Proposed
- **背景**：Rust 后端与 Node 桥实现同一套数据源与协议，新增/修改成本高且易漂移。
- **决策**：以 `src-tauri` 为权威数据源；Node 桥降级为可选 Web 预览，或彻底移除，前端只走 Tauri。
- **后果（更易）**：数据源与协议只有一份，拓展新源/改行为只改一处；前端 Transport 可插拔。
- **后果（更难）**：若删 Node 桥，则失去"纯浏览器独立运行"能力（可用 Tauri dev 替代）。

### ADR-002：引入虚拟滚动渲染层
- **状态**：Proposed
- **背景**：逐行建 DOM + MAX_ROWS 淘汰是高吞吐下的性能瓶颈。
- **决策**：渲染层改为窗口化虚拟列表，数据模型 `entries` 与渲染解耦。
- **后果（更易）**：稳定帧率、近乎无界容量、过滤/级别切换流畅。
- **后果（更难）**：前端引入渲染抽象与少量复杂度；联动定位（点击过滤行→全部窗格滚动）需基于虚拟列表的索引映射重写。

---

## 四、优先级路线图

**P0（解耦 + 卫生，立即可做）**
1. 删除 `web/web/`、`dist/lognote-web` 等泄漏的构建副本；隔离/外移 `rust/` 上游仓库。
2. 决策 ADR-001：删除 Node 桥或将其明确降级为可选预览（首选删除）。
3. 引入虚拟滚动（ADR-002）原型验证。

**P1（拓展性 + 性能）**
4. 前端按关注点拆分 ES 模块；定义 `Transport` 接口（Tauri/WS）。
5. `entries` 数据模型与渲染解耦；评估环形缓冲/索引。
6. 配置严格 CSP；本地打包或移除 Three.js CDN 依赖。

**P2（打磨）**
7. 解析单一真相源（WASM 取舍）；移除 JS 重复解析或移除 WASM。
8. 粒子背景流式暂停/降级。
9. 状态/并发优化（saver 归属、背压上限）；协议 schema 化。

---

## 五、总体取舍说明

- **虚拟滚动**：增加少量前端复杂度，换来无界可扩展性与稳定帧率——值得（性能优先）。
- **删除 Node 桥**：牺牲"纯 Web 独立运行"，换取解耦与单一真相源——若 Web 预览非必需则强烈推荐。
- **保留/移除 WASM**：保留有打包与维护成本，当前收益仅限解析一行字符串——建议先 consolidation，再决定是否继续投入。
- **原则**：以"无架构宇航员"为准，任何抽象（虚拟列表、Transport 接口、WASM）都必须先证明它解决了真实瓶颈，再引入。
