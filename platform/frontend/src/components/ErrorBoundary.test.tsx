import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';

function failedBoundary(error: Error) {
  const boundary = new ErrorBoundary({ children: createElement('div', null, '业务页面') });
  boundary.state = ErrorBoundary.getDerivedStateFromError(error);
  return boundary;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ErrorBoundary', () => {
  it('正常页面保留子组件', () => {
    const boundary = new ErrorBoundary({ children: createElement('p', null, '巡检表单') });
    expect(renderToStaticMarkup(boundary.render())).toBe('<p>巡检表单</p>');
  });

  it.each([
    'Failed to fetch dynamically imported module: https://example.test/console/assets/Monitoring-deadbeef.js',
    'error loading dynamically imported module: https://example.test/console/assets/Overview-deadbeef.js',
    'Importing a module script failed.',
    'Loading chunk 123 failed. (error: https://example.test/chunk.js)',
    'Loading CSS chunk 123 failed. (https://example.test/chunk.css)',
    'Failed to load module script: https://example.test/chunk.js',
    'Unable to preload CSS for /console/assets/Overview-deadbeef.css',
  ])('分包失败显示中文恢复说明并隐藏原始地址：%s', (message) => {
    const reload = vi.fn();
    vi.stubGlobal('window', { location: { reload } });
    const boundary = failedBoundary(new Error(message));
    const html = renderToStaticMarkup(boundary.render());
    expect(html).toContain('页面资源需要重新加载');
    expect(html).toContain('更新版本');
    expect(html).toContain('网络');
    expect(html).toContain('页面不会自动刷新');
    expect(html).toContain('尚未保存的表单');
    expect(html).not.toContain(message);
    expect(html).not.toContain('example.test');
    expect(html).not.toContain('deadbeef');
    expect(html).not.toContain('<details>');
    expect(reload).not.toHaveBeenCalled();
  });

  it('识别只有错误名的 ChunkLoadError，刷新仅由用户点击触发', () => {
    const error = new Error('资源不可用');
    error.name = 'ChunkLoadError';
    const reload = vi.fn();
    vi.stubGlobal('window', { location: { reload } });
    const boundary = failedBoundary(error);
    const result = boundary.render() as ReactElement<{ extra: ReactElement<{ onClick: () => void }> }>;
    expect(renderToStaticMarkup(result)).toContain('页面资源需要重新加载');
    expect(reload).not.toHaveBeenCalled();
    result.props.extra.props.onClick();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('普通错误提供友好说明，技术信息放入默认折叠详情且保留日志', () => {
    const error = new Error('Cannot read properties of undefined <script>alert(1)</script>');
    const boundary = failedBoundary(error);
    const reload = vi.fn();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('window', { location: { reload } });
    boundary.componentDidCatch(error, { componentStack: '\n at InspectionForm' });
    const html = renderToStaticMarkup(boundary.render());
    expect(html).toContain('页面暂时无法显示');
    expect(html).toContain('联系管理员');
    expect(html).toContain('<details>');
    expect(html).not.toContain('<details open');
    expect(html).toContain('<summary>技术详情（供排查）</summary>');
    expect(html.indexOf('Cannot read properties')).toBeGreaterThan(html.indexOf('<details>'));
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(log).toHaveBeenCalledWith('页面渲染错误', error, { componentStack: '\n at InspectionForm' });
    expect(reload).not.toHaveBeenCalled();
  });
});
