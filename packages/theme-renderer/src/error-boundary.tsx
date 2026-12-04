import { Component, type ErrorInfo, type ReactNode } from "react";

export interface ThemeSectionErrorBoundaryProps {
  children?: ReactNode;
  sectionId?: string;
  sectionType?: string;
}

interface ThemeSectionErrorBoundaryState {
  failed: boolean;
}

export class ThemeSectionErrorBoundary extends Component<
  ThemeSectionErrorBoundaryProps,
  ThemeSectionErrorBoundaryState
> {
  state: ThemeSectionErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): ThemeSectionErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(
      `[theme-renderer] section ${this.props.sectionType ?? "unknown"} (${this.props.sectionId ?? "unknown"}) failed to render`,
      error,
      info
    );
  }

  render(): ReactNode {
    if (this.state.failed) return null;
    return this.props.children ?? null;
  }
}
