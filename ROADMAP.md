# ROADMAP / 迭代记录

记录**长期搁置**的候选项与其判据，避免反复重提。新优化提案请先按文末「评估准则」过一遍。

---

## 长期搁置（经评估：必要性不大 / 与产品定位不匹配）

### F6 — 移除 `<script>` 注入路径 + `web_accessible_resources`（纯置换）

- **提出**：外部复评建议——interceptor 进 MAIN world 现有三条并存路径（①声明式 `content_scripts world:MAIN`、②background `executeScript world:MAIN` 兜底、③`content.js` 里 `<script src=getURL>`），③ 已被 ①② 覆盖；删 ③ 可顺带删 `web_accessible_resources`，收窄指纹面。
- **搁置理由**：
  - **收益小且关不干净**：唯一实质收益是关掉「页面 `fetch(chrome-extension://<id>/interceptor.js)` 探测扩展」这个指纹向量。但拦截器注入 MAIN world 后 patch 了 `fetch`/`XHR`、置了 `window.__APII_INIT`，运行时存在本就可被页面探测——删 WAR 只堵一个向量。且 SECURITY_AUDIT 已将 WAR 指纹归入**信息类观察（产品取舍）**，非缺陷。
  - **威胁模型不匹配**：本工具是**个人调试用途**，用户主动安装来抓自己查看的页面，「不被页面发现」不在威胁模型内，隐蔽性对本产品无价值。
  - **代价与风险不成比例**：声明式 `world:"MAIN"` 需 Chrome 111+，② 只在安装/重载对已开标签生效、不覆盖后续新导航；删 ③ 等于**主动放弃 Chrome <111**（新导航会两头落空、mock 静默失灵）。且动的是整个工具命脉（MAIN world 注入），须严格 CSP 站 + 普通站 + 重载 + 多 Chrome 版本真机回归。
- **结论**：长期搁置。除非产品定位改变（需要对抗页面反侦测），否则不做。

### F7 — 对 `src/interceptor/index.js` 开 `allowJs/checkJs`

- **提出**：复评建议——该文件 722 行纯 JS 未纳入 tsc，是「唯一剩下的未校验面」。
- **搁置理由**：
  - 它是**运行时层**，与硬约束「不碰运行时层、构建产物 `interceptor.js` 保持 51.51 kB」正面冲突。`checkJs` 几乎必然在此文件（fetch/XHR 猴补丁、`this` 体操、`arguments`、非标准属性 `_xrm`/`_xa`、大量隐式 any）报大量错误；修错即改运行时层、破坏尺寸基准并需重新冻结 golden，压制（`@ts-nocheck`）则等于开了又关、无意义。
  - 引擎逻辑已收敛到 `src/engine/engine.ts`（已类型检查 + `engine-drift.test.ts` golden 守卫），interceptor 剩的运行时胶水已被 207 行为测试 + golden + 51.51 kB 不变量三重兜住，「未校验面」已被部分缓解。
- **结论**：长期搁置。除非正式解除「不碰运行时层」约束，走「改 interceptor → 重冻 golden 基准 → 接受新产物尺寸」的完整流程。

---

## 评估准则（新优化提案先过这一关）

1. **收益 vs 风险/工作量**要成比例；命脉路径（MAIN world 注入、运行时层、认证头运行时逻辑）的改动风险按高估。
2. **结合工具的使用人员与用途**：本工具为**个人调试用途**，用户主动安装、抓自己查看的页面。凡属「对抗页面/隐蔽性/多租户安全」这类不在本威胁模型内的优化，收益要打到很低。
3. **必要性不大的优化，先告知用户再决定**，不擅自动手。宁可如实说「这条不值得做」，也不为完成度硬做。
4. 守住硬约束：不破坏现有功能、不碰运行时层（`interceptor.js` 保持 51.51 kB）、不降 `LOG_BODY_LIMIT`（10MB）、不擅自增生产依赖。
