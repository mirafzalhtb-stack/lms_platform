import React, { useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2, RefreshCw, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { lmsApi } from "../../api/endpoints";

interface HtmlPresentationFrameProps {
  materialId: string;
  title: string;
}

export const HtmlPresentationFrame: React.FC<HtmlPresentationFrameProps> = ({
  materialId,
  title,
}) => {
  const { t } = useTranslation("viewers");
  const containerRef = useRef<HTMLDivElement>(null);
  const [renderUrl, setRenderUrl] = useState<string | null>(null);
  const [sandboxAttr, setSandboxAttr] = useState("allow-scripts allow-forms");
  const [loading, setLoading] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const launch = async () => {
    setLoading(true);
    setHasError(false);
    try {
      const data = await lmsApi.launchPresentation(materialId);
      setRenderUrl(data.render_url);
      setSandboxAttr(data.recommended_sandbox_attr || "allow-scripts allow-forms");
    } catch {
      setHasError(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void launch();
  }, [materialId]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      await containerRef.current.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  };

  return (
    <div
      ref={containerRef}
      className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col shadow-sm"
    >
      <div className="px-4 py-2.5 bg-slate-900 text-white flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="text-sm font-medium truncate">{title}</span>
          <span className="text-[11px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded">
            {t("presentation.sandboxedBadge")}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void launch()}
            className="p-1.5 rounded hover:bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
            title={t("presentation.reload")}
            aria-label={t("presentation.reload")}
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3.5 h-3.5" /> {t("presentation.exitFullscreen")}
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5" /> {t("presentation.fullscreen")}
              </>
            )}
          </button>
        </div>
      </div>

      <div className={`relative w-full bg-slate-100 ${isFullscreen ? "flex-1" : "h-[600px]"}`}>
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-500">
            {t("presentation.loading")}
          </div>
        )}
        {hasError && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-rose-600 p-4">
            {t("presentation.launchError")}
          </div>
        )}
        {!loading && !hasError && renderUrl && (
          <iframe
            title={title}
            src={renderUrl}
            sandbox={sandboxAttr}
            allow="fullscreen"
            referrerPolicy="no-referrer"
            className="w-full h-full border-0 bg-white"
          />
        )}
      </div>
    </div>
  );
};
