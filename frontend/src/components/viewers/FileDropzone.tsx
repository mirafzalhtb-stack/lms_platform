import React, { useRef, useState } from "react";
import { FileCode2, FileText, Film, Image as ImageIcon, UploadCloud } from "lucide-react";
import { useTranslation } from "react-i18next";

interface FileDropzoneProps {
  accept: string;
  helperText: string;
  multiple?: boolean;
  uploading?: boolean;
  progress?: number;
  onFilesSelected: (files: File[]) => void;
}

export const FileDropzone: React.FC<FileDropzoneProps> = ({
  accept,
  helperText,
  multiple = false,
  uploading = false,
  progress = 0,
  onFilesSelected,
}) => {
  const { t } = useTranslation("viewers");
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) onFilesSelected(multiple ? files : [files[0]]);
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
      onClick={() => inputRef.current?.click()}
      className={`border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition ${
        dragging
          ? "border-indigo-500 bg-indigo-50/70"
          : "border-slate-300 bg-slate-50/60 hover:border-indigo-400 hover:bg-white"
      }`}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) onFilesSelected(files);
          e.target.value = "";
        }}
      />

      <div className="flex justify-center gap-2 text-slate-400 mb-2">
        <FileCode2 className="w-5 h-5" />
        <FileText className="w-5 h-5" />
        <ImageIcon className="w-5 h-5" />
        <Film className="w-5 h-5" />
      </div>

      <div className="flex items-center justify-center gap-1.5 text-sm font-medium text-slate-700">
        <UploadCloud className="w-4 h-4 text-indigo-600" />
        <span>{t("dropzone.prompt")}</span>
      </div>
      <p className="text-xs text-slate-500 mt-1">{helperText}</p>

      {uploading && (
        <div className="mt-4 max-w-xs mx-auto">
          <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-indigo-600 transition-all"
              style={{ width: `${progress}%` }}
            />
          </div>
          <p className="text-xs text-indigo-600 mt-1">{t("dropzone.uploading", { progress })}</p>
        </div>
      )}
    </div>
  );
};
