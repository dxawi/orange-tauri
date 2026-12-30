'use strict';
// 小窗拖动/缩放的纯计算（主进程用，单测覆盖）。
//
// 根因背景（2026-12-26 真机两轮反馈）：按住小窗拖动时尺寸自己变大。
// 旧实现两个隐患叠加：
// 1. 渲染层用 e.screenX / window.screenX 算目标位置再发给主进程
//    setPosition。渲染层坐标是 CSS 像素、主进程 bounds 是 DIP，
//    Windows 显示缩放（125%/150%）下两者换算取整误差随拖动累积。
// 2. will-resize 处理无条件采纳 newBounds.width 再 setBounds 写回。
//    无边框窗口在 Windows 上移动时系统也可能发 resize（边框厚度/
//    DPI 重算），newBounds 带上放大后的宽度，处理函数把它钉死，
//    每次移动涨一截，左右拖越久越大。
// 新做法：拖动全程主进程用 screen.getCursorScreenPoint()（DIP）
// 算位置，渲染层只发开始/移动/结束信号不传坐标；拖动目标 bounds
// 显式带拖动开始时的 width/height 钉死尺寸；will-resize 只处理
// 真正的边缘拖拽（details.edge 非空），无 edge 的一律拦下不写回。

// 拖动：光标 DIP 位移加到起始位置，尺寸恒为起始尺寸
function computeDragBounds(startCursor, startBounds, cursor) {
  return {
    x: Math.round(startBounds.x + (cursor.x - startCursor.x)),
    y: Math.round(startBounds.y + (cursor.y - startCursor.y)),
    width: startBounds.width,
    height: startBounds.height,
  };
}

// 边缘手动缩放：自由拉宽高、不锁比例（2026-12-26 Gong 定版
// 「不需要比例」）。拖左右只改宽、拖上下只改高、拖角同时改宽高，
// 锚定对边不跳位（拖左右边不动、拖上底边不动，反之亦然）。
// 最小 280x158 防拉没，最大由调用方传屏幕工作区尺寸不超屏幕。
// 画面在窗口内 object-fit: contain 按自身比例显示，黑边填充不变形。
// edge 为空（不是用户拉边缘，如移动时系统误发的 resize）返回 null，
// 调用方应 preventDefault 且不 setBounds，尺寸纹丝不动。
// 旧版按宽度推导高度（锁 16:9），拖上下边宽度不变、高度被钳回
// 原值，上下边拉不动——这正是真机反馈的根因。
function computeResizeBounds(newBounds, oldBounds, edge, limits = {}) {
  if (!edge) return null;
  const minW = limits.minWidth || 280;
  const minH = limits.minHeight || 158;
  const maxW = limits.maxWidth || Infinity;
  const maxH = limits.maxHeight || Infinity;
  const horiz = edge.includes('left') || edge.includes('right');
  const vert = edge.includes('top') || edge.includes('bottom');
  const width = horiz
    ? Math.min(maxW, Math.max(minW, Math.round(newBounds.width)))
    : oldBounds.width;
  const height = vert
    ? Math.min(maxH, Math.max(minH, Math.round(newBounds.height)))
    : oldBounds.height;
  const x = edge.includes('left') ? oldBounds.x + oldBounds.width - width : oldBounds.x;
  const y = edge.includes('top') ? oldBounds.y + oldBounds.height - height : oldBounds.y;
  return { x: Math.round(x), y: Math.round(y), width, height };
}

module.exports = { computeDragBounds, computeResizeBounds };
