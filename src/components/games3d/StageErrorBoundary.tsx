/**
 * 3D 舞台錯誤邊界：攔截懶載入失敗或 WebGL 渲染執行期例外，
 * 無縫回退至既有 2D 介面而不觸發全頁崩潰。
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';

/** 錯誤邊界參數。 */
export interface StageErrorBoundaryProps {
  /** 捕捉到錯誤時的回呼（由上層切換至 2D 降級模式）。 */
  readonly onError: (reason: string) => void;
  /** 降級時渲染的備援內容。 */
  readonly fallback?: ReactNode;
  readonly children: ReactNode;
}

interface StageErrorBoundaryState {
  readonly hasError: boolean;
}

/** 3D 舞台專用 React ErrorBoundary。 */
export class StageErrorBoundary extends Component<
  StageErrorBoundaryProps,
  StageErrorBoundaryState
> {
  override state: StageErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): StageErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    this.props.onError(error.message || '3D 舞台渲染發生未預期錯誤');
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return this.props.fallback ?? null;
    }
    return this.props.children;
  }
}
