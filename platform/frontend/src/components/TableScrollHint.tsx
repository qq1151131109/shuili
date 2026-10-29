import { useEffect } from 'react';

/**
 * 宽表横向滑动提示。
 *
 * 窄视口下 antd 表格在容器内横向滚动，但移动端不显示滚动条，用户不知道右边还有内容。
 * 这里只在「内容确实溢出」时给表格容器加 `is-scrollable` 类，滑到最右再加 `is-scrolled-end`，
 * 由 CSS 渲染右缘渐隐，不改变任何数据结构，也不拦截点击。
 */
export function TableScrollHint() {
  useEffect(() => {
    const watched = new WeakSet<Element>();
    let timer = 0;

    const toggle = (el: Element) => {
      const wrapper = el.closest('.ant-table-wrapper');
      if (!wrapper) return;
      const scrollable = el.scrollWidth > el.clientWidth + 2;
      wrapper.classList.toggle('is-scrollable', scrollable);
      if (!scrollable) wrapper.classList.remove('is-scrolled-end');
    };

    const scan = () => {
      document.querySelectorAll('.ant-table-content, .ant-table-body').forEach((el) => {
        if (!watched.has(el)) {
          watched.add(el);
          el.addEventListener(
            'scroll',
            () => {
              const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
              el.closest('.ant-table-wrapper')?.classList.toggle('is-scrolled-end', atEnd);
            },
            { passive: true },
          );
        }
        toggle(el);
      });
    };

    // 不用 requestAnimationFrame 节流：后台标签页会暂停 rAF，导致扫描永不执行
    const schedule = () => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        scan();
      }, 60);
    };

    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, { childList: true, subtree: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(document.body);
    scan();

    return () => {
      mutations.disconnect();
      resize.disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  return null;
}
