import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Editor from "@monaco-editor/react";
import { CheckCircle2, FlaskConical, Play, Send, Square, Terminal, XCircle } from "lucide-react";
import { getApiErrorMessage } from "../../../api/client";
import { lmsApi, type AssignmentDetail } from "../../../api/endpoints";
import { useToast } from "../../../components/ui/ToastContext";

interface PythonRunnerWorkspaceProps {
  assignment: AssignmentDetail;
}

interface TestResultItem {
  id: string;
  name: string;
  passed: boolean;
  expected: string;
  actual: string;
}

type RunnerStatus =
  | { kind: "ready" }
  | { kind: "loadingRuntime" }
  | { kind: "custom"; message: string }
  | { kind: "terminated" }
  | { kind: "finished"; ms: number }
  | { kind: "timedOut" }
  | { kind: "testsFinished"; passed: number; total: number };

export const PythonRunnerWorkspace: React.FC<PythonRunnerWorkspaceProps> = ({ assignment }) => {
  const { t } = useTranslation("student");
  const { notify } = useToast();
  const [code, setCode] = useState(
    () => assignment.python_config?.starter_code || t("python.starterCode")
  );
  const [stdin, setStdin] = useState("");
  const [stdout, setStdout] = useState("");
  const [stderr, setStderr] = useState("");
  const [exitCode, setExitCode] = useState<number>(0);
  const [execTimeMs, setExecTimeMs] = useState<number>(0);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<RunnerStatus>({ kind: "ready" });
  const [testResults, setTestResults] = useState<TestResultItem[]>([]);

  const workerRef = useRef<Worker | null>(null);
  const timeoutRef = useRef<number | null>(null);

  const ensureWorker = () => {
    if (!workerRef.current) {
      workerRef.current = new Worker(new URL("../../../workers/pyodide.worker.ts", import.meta.url), {
        type: "module",
      });
    }
    return workerRef.current;
  };

  useEffect(() => {
    return () => {
      if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
      workerRef.current?.terminate();
    };
  }, []);

  const executeOnce = async (source: string, inputData: string) => {
    return new Promise<{ stdout: string; stderr: string; exitCode: number; executionTimeMs: number }>(
      (resolve, reject) => {
        const worker = ensureWorker();
        const limit = (assignment.python_config?.time_limit_ms ?? 8000) + 15000;
        timeoutRef.current = window.setTimeout(() => {
          worker.terminate();
          workerRef.current = null;
          reject(new Error(t("python.errorTimedOut", { limit })));
        }, limit);

        worker.onmessage = (event) => {
          if (event.data.type === "status") {
            if (event.data.message === "Loading Python runtime (Pyodide)...") {
              setStatus({ kind: "loadingRuntime" });
            } else {
              setStatus({ kind: "custom", message: String(event.data.message ?? "") });
            }
          } else if (event.data.type === "result") {
            if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
            resolve({
              stdout: event.data.stdout ?? "",
              stderr: event.data.stderr ?? "",
              exitCode: event.data.exitCode ?? 0,
              executionTimeMs: event.data.executionTimeMs ?? 0,
            });
          }
        };
        worker.postMessage({ type: "run", code: source, stdin: inputData });
      }
    );
  };

  const stopExecution = () => {
    if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
    workerRef.current?.terminate();
    workerRef.current = null;
    setRunning(false);
    setStderr(t("python.stoppedByUser"));
    setExitCode(124);
    setStatus({ kind: "terminated" });
  };

  const runCode = async () => {
    setRunning(true);
    setStdout("");
    setStderr("");
    try {
      const res = await executeOnce(code, stdin);
      setStdout(res.stdout);
      setStderr(res.stderr);
      setExitCode(res.exitCode);
      setExecTimeMs(res.executionTimeMs);
      setStatus({ kind: "finished", ms: res.executionTimeMs });
    } catch (err) {
      setStderr(err instanceof Error ? err.message : String(err));
      setExitCode(124);
      setStatus({ kind: "timedOut" });
    } finally {
      setRunning(false);
    }
  };

  const runTestCases = async () => {
    const cases = assignment.python_config?.test_cases ?? [];
    if (cases.length === 0) return;
    setRunning(true);
    const results: TestResultItem[] = [];
    try {
      for (const tc of cases) {
        const res = await executeOnce(code, tc.stdin ?? "");
        const actual = res.stdout.trim();
        const expected = (tc.expected_stdout ?? "").trim();
        results.push({
          id: tc.id,
          name: tc.name,
          passed: res.exitCode === 0 && actual === expected,
          expected,
          actual: res.stderr ? t("python.errPrefix", { message: res.stderr.trim() }) : actual,
        });
      }
      setTestResults(results);
      const passedCount = results.filter((r) => r.passed).length;
      setStatus({ kind: "testsFinished", passed: passedCount, total: results.length });
    } catch (err) {
      notify(err instanceof Error ? err.message : t("python.toastTestInterrupted"), "error");
    } finally {
      setRunning(false);
    }
  };

  const handleSubmit = async () => {
    try {
      await lmsApi.submitPython(assignment.id, {
        source_code: code,
        stdout,
        stderr,
        exit_code: exitCode,
        execution_runtime: "pyodide",
        execution_time_ms: execTimeMs,
        test_results_json: testResults.map((r) => ({ ...r })),
      });
      notify(t("python.toastSubmitted"), "success");
    } catch (err) {
      notify(getApiErrorMessage(err, t("python.toastSubmitError")), "error");
    }
  };

  const visibleTests = assignment.python_config?.test_cases ?? [];
  const statusText =
    status.kind === "ready"
      ? t("python.status.ready")
      : status.kind === "loadingRuntime"
        ? t("python.status.loadingRuntime")
        : status.kind === "terminated"
          ? t("python.status.terminated")
          : status.kind === "finished"
            ? t("python.status.finished", { ms: status.ms })
            : status.kind === "timedOut"
              ? t("python.status.timedOut")
              : status.kind === "testsFinished"
                ? t("python.status.testsFinished", {
                    passed: status.passed,
                    total: status.total,
                  })
                : status.message;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl p-3">
        <div className="text-xs text-slate-600 flex items-center gap-2">
          <Terminal className="w-4 h-4 text-emerald-600" />
          <span>{statusText}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="px-2.5 py-1.5 text-xs border border-emerald-200 rounded-lg bg-emerald-50 text-emerald-700 font-medium">
            {t("python.runtimeBadge")}
          </span>
          {!running ? (
            <>
              <button
                type="button"
                onClick={() => void runCode()}
                className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" /> {t("python.runButton")}
              </button>
              {visibleTests.length > 0 && (
                <button
                  type="button"
                  onClick={() => void runTestCases()}
                  className="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FlaskConical className="w-3.5 h-3.5" />{" "}
                  {t("python.runTestsButton", { count: visibleTests.length })}
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={stopExecution}
              className="px-3.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" /> {t("python.stopButton")}
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleSubmit()}
            className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" /> {t("python.submitButton")}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-slate-950 rounded-xl overflow-hidden border border-slate-800 h-[460px]">
          <Editor
            height="100%"
            defaultLanguage="python"
            theme="vs-dark"
            value={code}
            onChange={(val) => setCode(val ?? "")}
            options={{ minimap: { enabled: false }, fontSize: 14, padding: { top: 12 } }}
          />
        </div>

        <div className="flex flex-col gap-3">
          <div className="bg-white border border-slate-200 rounded-xl p-3">
            <label className="block text-xs font-semibold text-slate-600 mb-1.5">
              {t("python.stdinLabel")}
            </label>
            <textarea
              rows={3}
              value={stdin}
              onChange={(e) => setStdin(e.target.value)}
              placeholder={t("python.stdinPlaceholder")}
              className="w-full p-2 text-xs font-mono border border-slate-300 rounded-lg"
            />
          </div>

          <div className="bg-slate-950 text-slate-100 rounded-xl p-3.5 flex-1 flex flex-col">
            <div className="text-[11px] font-semibold uppercase text-slate-400 mb-2">
              {t("python.consoleOutput")}
            </div>
            <pre className="text-xs font-mono text-emerald-300 whitespace-pre-wrap flex-1 overflow-y-auto">
              {stdout || (stderr ? "" : t("python.consoleEmptyHint"))}
            </pre>
            {stderr && (
              <pre className="text-xs font-mono text-rose-400 whitespace-pre-wrap mt-2 pt-2 border-t border-slate-800">
                {stderr}
              </pre>
            )}
          </div>
        </div>
      </div>

      {testResults.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
          <div className="text-xs font-semibold text-slate-700 uppercase">
            {t("python.testResultsTitle")}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {testResults.map((r) => (
              <div
                key={r.id}
                className={`p-3 rounded-lg border text-xs ${
                  r.passed ? "bg-emerald-50 border-emerald-200" : "bg-rose-50 border-rose-200"
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  {r.passed ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-600" />
                  )}
                  <span>{r.name}</span>
                </div>
                {!r.passed && (
                  <div className="mt-1 font-mono text-[11px] text-slate-700">
                    {t("python.expectedVsActual", {
                      expected: r.expected || t("python.emptyValue"),
                      actual: r.actual || t("python.emptyValue"),
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
