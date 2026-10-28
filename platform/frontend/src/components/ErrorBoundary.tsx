import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button, Result } from 'antd';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('页面渲染错误', error, info);
  }

  render() {
    if (this.state.error) {
      const error = this.state.error;
      const chunkLoadError = /ChunkLoadError|Loading (?:CSS )?chunk .+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Failed to load module script|Unable to preload CSS/i.test(`${error.name}: ${error.message}`);
      return (
        <Result
          status={chunkLoadError ? 'info' : '500'}
          title={chunkLoadError ? '页面资源需要重新加载' : '页面暂时无法显示'}
          subTitle={(
            <>
              <p>{chunkLoadError
                ? '系统可能已更新版本，或当前网络无法加载页面资源。请检查网络，确认已保存填写内容后再刷新页面。'
                : '页面遇到了问题。你可以稍后重试；若问题持续，请展开技术详情并联系管理员。'}</p>
              <p>页面不会自动刷新。刷新可能丢失尚未保存的表单内容；离线时请先恢复网络。</p>
              {!chunkLoadError && (
                <details>
                  <summary>技术详情（供排查）</summary>
                  <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', textAlign: 'left' }}>{error.toString()}</pre>
                </details>
              )}
            </>
          )}
          extra={<Button type="primary" onClick={() => window.location.reload()}>确认已保存，刷新页面</Button>}
        />
      );
    }
    return this.props.children;
  }
}
