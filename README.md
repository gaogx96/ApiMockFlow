# ApiMockFlow

Chrome 浏览器扩展 — API 请求拦截、Mock 数据注入、接口调试一体化工具。

> 当前版本 **v1.8.7** · [下载最新 Release](https://github.com/gaogx96/ApiMockFlow/releases/latest)

---

## 功能

**请求拦截与 Mock**
- 修改请求 URL / Header / Body
- 修改响应 Header / Body / 状态码
- 重定向、拦截（取消）请求
- 延迟响应模拟（毫秒级）
- 注入自定义 JavaScript 脚本（`ctx = { url, headers, body, crypto }`，恒在请求体/头改写之后执行；内置同步 `crypto`：md5 / sha1 / sha256 / hmacSha1 / hmacSha256 / base64，可用改写后的 body 重算签名头）

**规则匹配**
- 4 种匹配模式：精确 / 包含 / 正则 / 域名
- 按 HTTP 方法和资源类型过滤
- 规则分组管理，整组启停，支持删除分组（规则自动移入默认分组）
- 规则复制：一键复制规则生成禁用副本，快速创建变体
- 预编译正则索引，高性能匹配

**拦截日志**
- 实时显示被拦截的请求
- 原始 vs 修改后请求/响应对比（按行 LCS 比对，两栏严格对齐；JSON body 自动展开缩进，才看得出改了哪个字段）
- 一键从日志创建规则；详情里的规则名可点击直接打开编辑器
- 按方法 / 状态码 / 来源标签页 / 资源类型筛选，搜索可连带请求体与响应体
- 签名风险诊断：请求体被改写但带有基于 body 的签名头（且未用 injectScript 重算）时，标记 ⚠ 并提示服务端校验可能失败（常表现为 401 跳登录）

**DevTools 面板**
- 在 Chrome DevTools 里注册独立面板（`ApiMockFlow` 页签），三个子页签：
  - **请求**：默认只显示当前被检查标签页的请求，行内 hover 出「＋ Mock」「→ API」；支持搜索与方法/状态码筛选
  - **API 测试（简易）**：把选中请求的 URL / 方法 / 头 / 体带过来，改完直接发；不做多 Tab/历史/保存（那些回弹窗）
  - **规则（简易）**：列全部规则、搜索、开关、删除；新建走「从请求创建」，与弹窗共用同一份存储
- 创建 Mock 时自动预填：匹配方式「URL 包含」、值为去掉 query 的 path，内容取原响应体或请求体
- 需要宽屏和完整上下文时用面板；只是开关拦截、快速看一眼时用弹窗

**API 测试器**
- 多 Tab 请求界面
- cURL / HTTPie / OpenAPI 3.x / HAR 导入
- 请求/响应体 JSON 格式化、自动修复与压缩
- 响应体展示框随内容自适应高度
- 响应智能诊断：401/403/404/429/5xx/超时/JSON 异常自动提示
- 一键同步浏览器登录态（Cookie + 认证头）；当认证头镜像自某 Cookie（含 `Bearer <token>` 这类带方案前缀、值以 Cookie 结尾的写法）时自动跟随实时 Cookie 校正，避免重新登录 token 轮换后同步仍 401；提示条按新鲜度如实区分「已同步 / 抓包快照未知 / Token 已过期」，不谎报
- 请求历史与已保存请求，支持一键复制 cURL（脱敏/完整两种模式）
- 请求失败也会记录到历史，方便排查
- 响应 JSON 语法高亮

**接口项目（项目子页签）**
- 把若干条日志里的请求快照按顺序组织成项目，用于导出给 Postman / ApiFox / Claude Code 生成自动化脚本
- **从日志添加**：XHR/fetch 请求多选，按时间升序加入步骤；重复接口自动去重
- **步骤详情**：点步骤行展开，查看请求头 / 请求体 / 响应样例
- **导出前脱敏预选**：列出全部候选敏感字段（键名模式 + 值形态兜底，三层判定），
  数组里同一字段折叠成一行（`ossTemplateId ×6`）；勾选的替换成 `{{占位符}}`，不勾的按原文导出；
  方案前缀保留（`Bearer {{authorization}}`）
- **三种导出产物**：`.postman.json`（Collection v2.1，Postman/ApiFox 可直接导入）、
  `.md`（请求 + 响应样例 + 变量说明，给 AI / 人看）、`.raw.json`（导回用，含步骤 id 与元数据）
- **导入**：支持 `.raw.json`（按项目 id 合并）与 Postman Collection v2.1（按项目名合并）；
  导回时用本地项目的真实值**还原占位符**，脱敏导出不会把本地 token 弄丢

**其他**
- 石墨薄雾主题：亮 / 暗双主题，一键切换
- 独立窗口模式：完整界面可在独立浏览器窗口中打开（`?window=1`）
- Toast 通知（替代 alert/confirm）
- 页面 Badge 显示实时拦截数
- 安装后自动注入已有标签页（无需刷新）；拦截器经 manifest `world:MAIN` 声明式注入，兼容严格 CSP 站点
- 主文档与所有 iframe（`all_frames`）都注入：H+ 等「外壳 + `<iframe class="J_iframe">` 业务页」的后台系统，真正的 XHR 在子框架里，只在顶层注入会抓不到也 mock 不了

---

## 安装

1. 从 [Releases](https://github.com/gaogx96/ApiMockFlow/releases) 下载最新 zip
2. 解压
3. Chrome 地址栏输入 `chrome://extensions/`
4. 开启 **开发者模式**
5. 点击 **加载已解压的扩展程序**，选择解压后的文件夹

---

## 开发

```bash
npm install          # 安装依赖
npm run dev          # 开发模式
npm run build        # 生产构建（esbuild 压缩，输出到 dist/）
npm test             # 运行单测（vitest）
```

---

## 技术架构

```
页面 fetch/XHR
    ↓
interceptor.js（主世界注入，预编译正则索引匹配）
    ↓
应用请求修改 → 发送真实请求 → 应用响应修改
    ↓
返回修改后的响应给页面
```

```
src/
├── background/index.ts      # Service Worker：规则引擎、消息处理、API 代理
├── background/logStore.ts    # 拦截日志的 IndexedDB 后端（追加/淘汰/增量读取）
├── content/index.ts          # Content Script：状态同步、Badge、脚本注入
├── engine/engine.ts          # 匹配/改写引擎（运行时层与单测共用的单一实现）
├── interceptor/index.js      # 运行时层：fetch/XHR 猴补丁、消息桥（构建为 interceptor.js）
├── devtools/                 # Chrome DevTools 面板
│   ├── devtools.ts           # 注册面板（路径相对扩展根）
│   ├── entry.tsx             # 面板挂载入口
│   ├── DevToolsPanel.tsx     # 三页签外壳 + 请求列表
│   ├── MockDialog.tsx        # 从请求创建 Mock 规则
│   ├── ApiTester.tsx         # 简易 API 测试器
│   └── RulesPanel.tsx        # 简易规则列表
├── popup/
│   ├── App.tsx               # 主布局（顶部 Tab 导航、主题切换、独立窗口入口）
│   ├── ErrorBoundary.tsx     # 渲染错误兜底
│   ├── compositor.ts         # 弹窗合成器“推迟呈现”节流绕过
│   ├── components/           # 共享 UI 组件（Icon/Select/MultiSelect/TabStrip/SearchBar/KeyValueEditor/Tooltip）
│   └── pages/
│       ├── RuleList.tsx      # 规则列表（搜索防抖、分组筛选）
│       ├── RuleEditor.tsx    # 规则编辑器（全屏模式支持）
│       ├── ApiTester.tsx     # API 测试器（多 Tab、JSON 高亮）
│       ├── ProjectsPanel.tsx # 接口项目（从日志添加/步骤详情/导入/导出）
│       └── NetworkLog.tsx    # 拦截日志（LCS diff、多维筛选）
├── shared/
│   ├── types.ts              # 类型定义
│   ├── log-view.ts           # 日志派生判定（状态码分段/观察归类/资源类型/标签页归属）
│   ├── http-headers.ts       # 请求头文本互转 + 托管头剔除
│   ├── diff.ts               # 行级 LCS diff
│   ├── json-format.ts        # JSON 格式化/修复/压缩、展示用展开
│   ├── ime.ts                # 输入法安全的 Enter 判定
│   ├── domain-filter.ts      # 认证抓取白名单的域名校验
│   ├── project-types.ts      # 接口项目类型（项目/步骤/从日志生成快照）
│   ├── sanitize.ts           # 导出脱敏（扫描候选 / 按选择替换 / 占位符还原映射）
│   ├── project-export.ts     # 导出 Postman v2.1 / Markdown / raw.json
│   ├── project-import.ts     # 导入 raw.json / Postman 集合 + 还原本地真实值
│   ├── toast.ts              # Toast/Confirm 通知
│   ├── import-parser.ts      # cURL/HTTPie/OpenAPI/HAR 解析
│   └── constants.ts          # 常量
├── __tests__/                # 单测（18 个文件，342 用例）
└── styles/global.css         # 全局样式 + 石墨薄雾 亮/暗双主题
```

---

## 安全设计

- SSRF 防护：API 测试器拦截 IPv4/IPv6 私有地址
- 安全 Header 保护：CSP、HSTS、Set-Cookie 等不可被规则移除
- 导入校验：规则数量限制、字段校验、injectScript 自动剥离
- 项目导出脱敏：敏感字段（认证头/Cookie/键名匹配/值形态兜底）替换为 `{{占位符}}`，导出前用户可逐项勾选；真实值留在本地，导回时按本地项目还原
- 响应体口径：拦截日志单条 body 完整保留（10MB 上限），单条日志投递上限 16MB、日志总量 32MB（500 条或 32MB 任一超限即从最旧整条淘汰，绝不截断单条 body）；API 测试响应展示 100KB 截断，已保存请求的响应持久化 2MB 上限（超限只存截断标记）
- 生产构建：主包 esbuild 压缩、sourcemap 关闭、console 已清理；`interceptor.js` 为独立构建，刻意保留未压缩（`minify: false`），以便与冻结基准 `interceptor.golden.js` 逐行 diff

---

## 更新日志

### v1.8.7
- **新增「接口项目」**（弹窗 → 测试 → 项目子页签）。把若干条日志里的请求快照按顺序组织成项目，用于导出给 Postman / ApiFox / Claude Code 生成自动化脚本：
  - **从日志添加**：从 XHR/fetch 请求多选，按时间升序加入；重复接口自动去重
  - **步骤详情**：点步骤行展开查看请求头 / 请求体 / 响应样例
  - **导出前脱敏预选**：列出全部候选敏感字段，**默认全选**，可逐项取消；数组里同一字段折叠成一行（`ossTemplateId ×6`）。勾选的替换成 `{{占位符}}`，不勾的按原文导出
  - **三种导出产物**：`.postman.json`（Collection v2.1）、`.md`（给 AI / 人）、`.raw.json`（导回用）
  - **导入**：支持 `.raw.json`（按项目 id 合并）和 Postman Collection v2.1（按项目名合并）；
    导回时用本地项目的真实值**还原占位符**——脱敏导出不会把本地 token 弄丢
- **脱敏三层判定**：头部精确名单（`authorization` / `cookie` 等）、键名模式（`token` / `secret` / `password` / `sign` 等，大小写不敏感）、值形态兜底（JWT / 长 hex / 长 base64）。方案前缀保留（`Bearer {{authorization}}`），否则导回后拼出来是裸 token 会 401
- **修复**：项目列表页的导出按钮点了没反应（导出对话框只在项目详情分支渲染，列表分支漏了）；删除项目/步骤卡顿（存储写入 await 阻塞了状态更新，改为状态先落地、写入串行放后台；并补上 `kickCompositorPresent` 防止弹窗延迟上屏）
- 新增 `sanitize` / `project-export` / `project-import` 相关单测，共 **342** 用例；`interceptor.js` 仍为 51.51 kB，运行时层未改动

### v1.8.6
- **新增 DevTools 面板**。在 Chrome 开发者工具里注册 `ApiMockFlow` 页签，三个子页签：
  - **请求**：默认只显示**当前被检查标签页**的请求（`inspectedWindow.tabId`）——这是弹窗做不到的，它不知道自己对应哪个页面的 DevTools。搜索、按方法/状态码筛选，行内 hover 出「＋ Mock」「→ API」
  - **API 测试（简易）**：把选中请求的 URL / 方法 / 头 / 体带过来，改完直接发，JSON 响应自动格式化（可切回原始字节）。不做多 Tab/历史/保存/cURL 导入——那些回弹窗
  - **规则（简易）**：列全部规则、搜索、开关、删除；与弹窗共用同一份存储，两边即时同步
- **Mock 创建预填**。匹配方式默认「URL 包含」、值是去掉 query 的 path（分页/时间戳变化不该失配），内容取原响应体或请求体；可一键 JSON 格式化。点「＋ Mock」**不会**顺带把请求填进 API 测试页
- **日志页大改**
  - 状态码从第二行标签堆移到第一行固定列，扫描报错时视线只走一列
  - diff 改为 LCS 逐行比对 + 缺行补空，两栏严格对齐。原实现按「这行在另一侧存在吗」的集合判断，导致重复行改了标不出、行序变化被误判成修改、行数不同时错位
  - 请求/响应 body 先展开成缩进 JSON 再比对——压缩成一行的响应此前只会整块全红/全绿
  - 新增状态下拉（只列当前视图出现过的分段）与标签页下拉；行内标签页徽标点击即筛选
  - 类型筛选改为多选，枚举与「抓取类型」共用同一份定义
  - 搜索支持连带请求体/响应体（单条 256KB 上限，超限在底部提示）
  - 日志条目新增 `tabId` / `tabTitle`，由 background 从 `sender.tab` 侧补写（**不接受 payload 自报**，防页面伪造嫁祸）
  - 新增 `LOG_GET_SINCE` 增量拉取：按 seq 只取新增，一致性校验失败时回退全量
- **共享逻辑抽取**。`shared/log-view.ts`（状态码分段、观察/规则归类、资源类型、标签页归属）与 `shared/http-headers.ts`（请求头文本互转 + 浏览器托管头剔除）此前在弹窗日志页、App 角标计数、DevTools 面板三处各写一份。尤其 `isObservedLog`：角标与列表口径一旦漂移，就会出现「列表空、角标还在涨」
- **构建守卫**。新增两条构建期断言：每个 HTML 必须真的引用自己的脚本；manifest 引用的页面文件必须存在。面板开发中踩到过「多个 HTML 入口撞名成 index、后一个覆盖前一个，面板代码整个丢失且构建不报错」——这类静默失败必须炸在构建期
- 修复：面板的 tabId 用 `useRef` 导致 UI 不重渲染、筛选依赖不到；表格 `table-layout:fixed`，超长 URL 不再撑宽表格把操作按钮挤出视口
- 新增 `log-view` / `http-headers` 单测，共 284 用例；`interceptor.js` 仍为 51.51 kB，运行时层未改动

### v1.8.5
- **修复中文输入法下按 Enter 误触发操作**（8 处）。用拼音/日文/韩文输入时，「按 Enter 选候选词」的 keydown 同样满足 `key === 'Enter'`，被当成提交：分组名 / 标签名被截断成拼音前缀、搜索框一按回车就跳走、**URL 栏选词那一下直接把请求发出去**。新增 `shared/ime.ts` 的 `isImeComposing()`，判据同时看 `isComposing` 与 `keyCode === 229`——只留前者在 Safari 上挡不住（WebKit bug 165004 会让 `compositionend` 先于确认用的 keydown 派发，此时 `isComposing` 已被重置）。按钮/下拉等非文本控件不受影响，保持原样
- **修复白名单「配了却没生效」**。原先只要白名单里**任意一条**生成了非法的 match pattern，`addListener` 就整条抛错，catch 里静默回退 `<all_urls>`——白名单整体失效、变成全站抓取，且没有任何提示，用户以为限定了范围实际没有。典型触发：`[::1]`（归一后变成 `::1`）、含空格的域名（URL 解析失败）。改为 `shared/domain-filter.ts` 逐条校验、逐条丢弃，正常条目照常生效；弹窗复用同一纯函数，把无效条目标红并提示「该条已被忽略（不影响其它条目）」
- **降低后台常驻开销**。`webRequest.onCompleted` 原在每个 script / stylesheet / image / font / media 完成事件上都读三次 `chrome.storage.local`（一个普通页面 50~200 次），而观察开关默认是关的。改为模块顶层读一次、整条 SW 生命周期共用一个在途 promise。**刻意不用「先同步返回」**：那会让冷启动几毫秒内的观察事件静默丢失，观察日志出现无法解释的空洞；现在事件排队等一次种子，一条都不丢
- **白名单刷新按钮给了反馈**：点击后图标旋转、文字变「读取中」，读完显示「已刷新 · 发现 N 个站点」并在 2.6 秒后淡出（此前列表没变化时看不出点没点上），同时带 `aria-live` 播报
- **暗色模式补齐原生控件**：设 `color-scheme`，暗色下 checkbox 勾选态、文本选中高亮、自动填充底色不再残留系统亮色
- **字体只打包 latin 子集**：产物字体从 30 个文件 / ~330 KB 降到 10 个 / 148.5 KB。界面文案是中文、走 PingFang SC / Microsoft YaHei 回退，latin-ext 与 vietnamese 一个字形都用不到
- 新增 `domain-filter` 与 `ime` 相关单测，共 235 用例；`interceptor.js` 仍为 51.51 kB，运行时层未改动

### v1.8.4
- **修复 iframe 内的接口「抓不到也 mock 不了」**。content script 与拦截器此前只注入顶层框架；而大量后台系统（典型是 H+ 风格后台外壳，如点众智投 `market-admin`：`contabs.js` 点击菜单时动态创建 `<iframe class="J_iframe">` 装载业务页）把每个业务页装在 iframe 里，XHR 全发生在子框架 —— 于是顶层框架的拦截器永远匹配不到，日志为空、规则不生效，而页面本身一切正常，极易误判成「插件坏了」。现在 manifest 的两条 `content_scripts` 与 background 的 `injectAllTabs` 兜底都加了 `all_frames`，主文档和所有 iframe 都会注入
- 子框架只做「状态同步 + 日志转发」，不绘制角标（角标是 `position:fixed` 覆盖在右上角的单例 UI，每帧各画一个会重叠堆叠）；顶层角标仍照常统计
- 排查手法沉淀：先用 CDP `Extensions.loadUnpacked` 加载 `dist/`，在 iframe 内 `evaluate` 检查 `window.__APII_INIT` 与 `String(window.fetch)` 是否被 patch，即可区分「没注入」与「注入了但规则没匹配」

### v1.8.3
- **修复「同步登录态后浏览器会话反而过期」**。认证头缓存原先不记抓包时间，且陈旧快照会被照发：同步时把很久以前抓到的旧 token 写进请求头发出去，后端判定异常并踢掉会话，重新登录后又同步旧 token，形成死循环（重启浏览器清掉 session 缓存才恢复）。现在认证头带抓包时间戳，只写入「可确信是当前会话」的头——镜像已随实时 Cookie 校正、未过期 JWT、或 10 分钟内新抓到的；其余视为陈旧快照，**不写入请求头且从标签请求头中移除同名同值的旧值**，并在提示条如实说明跳过几个。已过期 JWT 优先判为陈旧（即便刚抓到也不再使用）
- **新增「清空认证头缓存」按钮**：免重启浏览器即可丢弃陈旧快照，立即脱离上述死循环
- **白名单面板补提示**：只勾接口域名可能漏抓登录请求（登录常走 sso.xxx.com 等其它子域），需把登录域名一并勾上
- **API 测试器已保存请求**：名称悬停显示全名（此前长名被截断且无提示）
- **标签栏**：标签过多出现横向滚动条时不再挤压标签高度（栏高 28→33，滚动条落在留白里）
- 新增 `auth-freshness` 判定的单测，共 215 用例

### v1.8.2
- **安全：修复 `APII_TAKEOVER` 页面可伪造的静默自杀开关**。`world:MAIN` 迁移后新增的跨世界接管握手原先仅按 `INSTANCE_ID` 排除自身广播，页面一行 `window.postMessage({type:'APII_TAKEOVER',...})` 即可诱导内容脚本自我拆除（摘监听/定时器、`superseded=true`），致规则永久冻结、日志静默断流且零信号。`onTakeover` 入口加 `if (extAlive()) return;`——活扩展上下文绝不让位，仅 `chrome.runtime` 已失效的孤儿才让位（重载修复链路保留），判据读接收方自身 `chrome.runtime.id`，页面无法伪造
- **文档口径校正**：README 认证头如实表述「默认全站监听 XHR、可勾选白名单收窄」（此前误称「默认不再全站监听」）；「esbuild 压缩」区分主包与 `interceptor.js`（后者 `minify:false` 以便与 golden 逐行 diff）；SECURITY_AUDIT 更新审计范围并补 world:MAIN / TAKEOVER / IndexedDB 三个新面
- **测试**：新增 `logStore` IndexedDB 行为单测（淘汰/meta 一致性/clearScope/迁移幂等），共 207 用例
- 新增 `ROADMAP.md` 记录长期搁置项（F6 纯置换注入、F7 interceptor 类型检查）与优化评估准则

### v1.8.1
- **修复同步登录态：shiro 式镜像认证头不刷新**。镜像链路检测原先只做「值全等」匹配，漏掉 `Authorization: Bearer <token>`（带方案前缀）而 Cookie 存裸 token 的**后缀镜像**，导致链路永不建立、token 轮换后仍塞旧值（只有 Cookie 实时刷新）。改为「后缀相等 + 记录前缀」，校正时用 `前缀 + 实时 Cookie 值` 重建认证头
- **提示条不再误报「已同步」**。按新鲜度分级：镜像已实时校正或未过期 JWT → 计入「已同步」；已过期 JWT → 提示重新登录；既非镜像又非 JWT 的不透明快照 token → 如实标注「取自上次抓包、无法确认是否最新」。认证头**采集**逻辑不变，Bearer JWT 等常见场景无回归

### v1.8.0
- **拦截器改 `world:MAIN` 声明式注入**：兼容严格 CSP 站点；安装/重载后自动接管已开标签页（无需刷新），跨世界 `APII_TAKEOVER` 握手消除重载后 mock/日志失效
- **拦截日志迁 IndexedDB + 分片**：单条 body 完整保留（10MB），投递上限 16MB、总量 32MB，消除逐条 re-stringify 开销
- **API 测试器拆分 + 懒加载**：抽出纯函数/无状态组件到同级模块，`React.lazy` 拆出独立 chunk，弹窗首开更快
- **新增 HAR 导入**：多 entries 走既有多请求导入流程
- 认证头抓取默认全站监听 XHR，可在白名单勾选域名收窄监听范围与 SW 唤醒频率；引擎收敛为单一 TS 源并加漂移守卫测试（199 用例）
- 文档口径同步、injectScript 明示「以页面自身权限执行」

### v1.7.0
- **石墨薄雾 UI 改版**：全新亮/暗双主题，一键切换；新增共享组件（Icon/Select/TabStrip/SearchBar/KeyValueEditor/Tooltip），弹窗改圆角浮卡布局
- 移除废弃的全屏模式，改用独立窗口模式（`?window=1`）
- 引擎修复：XHR 代理改头/改 URL 只记一条规则日志；responseType 感知的 Mock 投递（json 解析为对象 / text / 二进制回退）；改请求不改响应场景正确回传；修复请求改写破坏鉴权导致的 401
- 弹窗合成器“推迟呈现”节流绕过：展开分组、保存/导入/白名单对话框不再延迟数秒上屏
- 拦截日志分视图刷新独立 / 持久化 / 冻结；API 测试页标签持久化 / 重命名 / 分组

---

## 许可证

MIT
