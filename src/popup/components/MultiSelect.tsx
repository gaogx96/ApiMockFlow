import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icon';

/** 菜单最小宽度：与 CSS .multi-menu 的 min-width 保持一致，定位计算要用同一个值 */
const MIN_MENU_WIDTH = 170;

/**
 * 多选下拉（与 Select 同一套外观与弹层行为，区别是「勾选不关闭」）。
 *
 * 为什么单独一个组件而不是给 Select 加 mode：
 *   Select 的语义是「单选、选中即关闭」，键盘是 ↑↓ + Enter 移动选中项；
 *   多选是「勾选/取消、菜单保持打开、可全选/全不选」，键盘是 Space 切换、Enter 关闭。
 *   两者交互模型不同，硬塞进一个组件的分支只会让两边都变难读。
 *
 * 弹层定位、portal、越界上翻、点击外部/Esc 关闭，全部照搬 Select 的做法，
 * 保证同一工具栏里的控件行为一致。
 */
export interface MultiOption {
  value: string;
  label: string;
  /** 可选：选项右侧的分面计数 */
  count?: number;
}

interface MultiSelectProps {
  options: MultiOption[];
  values: Set<string>;
  onChange: (next: Set<string>) => void;
  /** 触发器内容；给定已选数与总项数，便于调用方决定显示「已选数量」还是图标 */
  renderTrigger?: (selectedCount: number, totalCount: number) => React.ReactNode;
  /** 仅图标触发器（抓取类型那种紧凑按钮） */
  iconOnly?: boolean;
  /** 是否有偏离默认的选中状态（决定触发器是否高亮） */
  active?: boolean;
  /** 无障碍标签 / 悬浮提示 */
  tip?: string;
  label?: string;
  className?: string;
  style?: React.CSSProperties;
  /** 触发器按钮的完整 className 覆盖（用于复用现有按钮样式，如工具栏图标钮） */
  triggerClassName?: string;
}

export default function MultiSelect({
  options, values, onChange, renderTrigger, iconOnly, active, tip, className = '', style, triggerClassName,
}: MultiSelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; minWidth: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selectedCount = options.filter(o => values.has(o.value)).length;

  // 依触发器 rect 计算弹层位置；下方放不下则上翻，并夹在视口内。
  const place = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const mh = menuRef.current?.offsetHeight ?? 0;
    const vh = window.innerHeight;

    // 垂直：下方放不下就上翻
    let top = r.bottom + 4;
    if (mh && top + mh > vh - 8) top = Math.max(8, r.top - mh - 4);

    // 水平：菜单默认与触发器左对齐；若会超出视口右缘，则改为右对齐触发器右缘，
    // 并夹在视口内。工具栏最右的图标按钮如果不做这一步，170px 宽的菜单会
    // 整个甩到弹窗外面看不见（触发钮 x≈590，640 宽的弹窗放不下）。
    const minWidth = Math.max(r.width, MIN_MENU_WIDTH);
    let left = r.left;
    if (left + minWidth > window.innerWidth - 8) {
      left = Math.max(8, r.right - minWidth);
    }
    setPos({ left, top, minWidth });
  }, []);

  const openMenu = () => {
    setActiveIdx(0);
    place();
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open) return;
    place();
  }, [open, activeIdx, place]);

  useEffect(() => {
    if (open) menuRef.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      // Esc 关闭并把焦点还给触发器
      if (e.key === 'Escape') { setOpen(false); triggerRef.current?.focus({ preventScroll: true }); }
    };
    const onReflow = (e: Event) => {
      if (e.type === 'scroll' && menuRef.current?.contains(e.target as Node)) return;
      place();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onReflow, true);
    window.addEventListener('resize', onReflow);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onReflow, true);
      window.removeEventListener('resize', onReflow);
    };
  }, [open, place]);

  const toggle = (v: string) => {
    const next = new Set(values);
    if (next.has(v)) next.delete(v); else next.add(v);
    onChange(next);
  };

  const setAll = (on: boolean) => {
    onChange(on ? new Set(options.map(o => o.value)) : new Set());
  };

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx(i => Math.min(options.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx(i => Math.max(0, i - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setActiveIdx(0); }
    else if (e.key === 'End') { e.preventDefault(); setActiveIdx(options.length - 1); }
    else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      const o = options[activeIdx];
      if (o) toggle(o.value);
    } else if (e.key === 'Escape') {
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={tip}
        data-tip={tip}
        className={triggerClassName || `select-trigger ${iconOnly ? 'plain icon-only' : ''} ${active ? 'on' : ''} ${className}`}
        style={style}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        {renderTrigger
          ? renderTrigger(selectedCount, options.length)
          : <span className="select-value">{selectedCount ? `${selectedCount} 项` : '全部'}</span>}
        {!iconOnly && <Icon name="chevron-down" size={12} className="select-chev" />}
      </button>

      {open && pos && createPortal(
        <div
          ref={menuRef}
          role="listbox"
          aria-multiselectable="true"
          tabIndex={-1}
          className="select-menu multi-menu"
          style={{ left: pos.left, top: pos.top, minWidth: pos.minWidth }}
          onKeyDown={onMenuKey}
        >
          {options.map((o, i) => {
            const checked = values.has(o.value);
            return (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={checked}
                className={`menu-item multi-item ${i === activeIdx ? 'active' : ''}`}
                onMouseEnter={() => setActiveIdx(i)}
                onClick={() => toggle(o.value)}
              >
                <span className="multi-box" aria-hidden="true">
                  {checked && <Icon name="check" size={10} />}
                </span>
                <span className="select-opt-label">{o.label}</span>
                {typeof o.count === 'number' && <span className="multi-count">{o.count}</span>}
              </button>
            );
          })}
          <div className="multi-foot">
            <button type="button" onClick={() => setAll(true)}>全选</button>
            <button type="button" onClick={() => setAll(false)}>全不选</button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
