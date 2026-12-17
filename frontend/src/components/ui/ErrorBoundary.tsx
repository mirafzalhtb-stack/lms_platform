import React from "react";
import i18n from "../../core/i18n";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error.message || "" };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
          <div className="bg-white border border-rose-200 rounded-2xl p-6 max-w-md text-center space-y-3 shadow-sm">
            <h1 className="text-lg font-bold text-slate-900">{i18n.t("errors:boundary.title")}</h1>
            <p className="text-sm text-rose-600">
              {this.state.message || i18n.t("errors:boundary.unexpected")}
            </p>
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-indigo-600 text-white text-sm rounded-lg cursor-pointer"
            >
              {i18n.t("errors:boundary.reload")}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
