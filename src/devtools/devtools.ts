// DevTools 启动页：只在开发者工具打开时运行，不可见，唯一职责是注册面板。
//
// 关键坑（官方文档特别标注）：panels.create() 的页面路径是**相对扩展根**，
// 不是相对本文件所在目录。所以写 'devtools-panel.html'（构建后落在 dist 根），
// 而不是 './panel/index.html' 这种相对写法——后者会解析成 dist/devtools/panel/... 找不到。
chrome.devtools.panels.create(
  'ApiMockFlow',
  '',                 // 图标留空：DevTools 会用默认图标，避免再引一份资源
  'devtools-panel.html',
  (panel) => {
    // 面板显示/隐藏时可以做刷新，当前不需要：
    // 面板自己监听 storage 变更，隐藏期间重新显示时会重新拉一次日志。
    panel.onShown.addListener(() => {});
  }
);
