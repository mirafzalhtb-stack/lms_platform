import React, { useEffect, useRef, useState } from "react";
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

export const PythonRunnerWorkspace: React.FC<PythonRunnerWorkspaceProps> = ({ assignment }) => {
  const { notify } = useToast();
  const [code, setCode] = useState(
    assignment.python_config?.starter_code || "# Write your Python code here\nprint('Hello LMS!')\n"
  );
  const [stdin, setStdin] = useState("");
  const [stdout, setStdout] = useState("");
  const [stderr, setStderr] = useState("");
  const [exitCode, setExitCode] = useState<number>(0);
  const [execTimeMs, setExecTimeMs] = useState<number>(0);
  const [running, setRunning] = useState(false);
  const [runtime, setRuntime] = useState<"pyodide" | "sandbox_api">("pyodide");
  const [status, setStatus] = useState<string>("Ready (In-browser Pyodide WASM)");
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
    if (runtime === "sandbox_api") {
      setStatus("Running on server sandbox...");
      const res = await lmsApi.executePythonSandbox({
        assignment_id: assignment.id,
        source_code: source,
        stdin: inputData,
      });
      return {
        stdout: res.stdout,
        stderr: res.stderr,
        exitCode: res.exit_code,
        executionTimeMs: res.execution_time_ms,
      };
    }
    return new Promise<{ stdout: string; stderr: string; exitCode: number; executionTimeMs: number }>(
      (resolve, reject) => {
        const worker = ensureWorker();
        const limit = (assignment.python_config?.time_limit_ms ?? 8000) + 15000;
        timeoutRef.current = window.setTimeout(() => {
          worker.terminate();
          workerRef.current = null;
          reject(new Error(`Execution timed out after ${limit} ms.`));
        }, limit);

        worker.onmessage = (event) => {
          if (event.data.type === "status") {
            setStatus(event.data.message);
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
    setStderr("Execution stopped by user.");
    setExitCode(124);
    setStatus("Terminated");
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
      setStatus(`Finished in ${res.executionTimeMs} ms`);
    } catch (err) {
      setStderr(err instanceof Error ? err.message : String(err));
      setExitCode(124);
      setStatus("Timed out");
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
          actual: res.stderr ? `ERR: ${res.stderr.trim()}` : actual,
        });
      }
      setTestResults(results);
      const passedCount = results.filter((r) => r.passed).length;
      setStatus(`Tests finished: ${passedCount}/${results.length} passed`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Test execution interrupted", "error");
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
        execution_runtime: runtime,
        execution_time_ms: execTimeMs,
        test_results_json: testResults.map((r) => ({ ...r })),
      });
      notify("Python solution and execution output submitted!", "success");
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to submit Python solution."), "error");
    }
  };

  const visibleTests = assignment.python_config?.test_cases ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl p-3">
        <div className="text-xs text-slate-600 flex items-center gap-2">
          <Terminal className="w-4 h-4 text-emerald-600" />
          <span>{status}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={runtime}
            onChange={(e) => setRuntime(e.target.value as "pyodide" | "sandbox_api")}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-700"
          >
            <option value="pyodide">In-Browser (Pyodide)</option>
            <option value="sandbox_api">Server Sandbox</option>
          </select>
          {!running ? (
            <>
              <button
                type="button"
                onClick={() => void runCode()}
                className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" /> Run Python
              </button>
              {visibleTests.length > 0 && (
                <button
                  type="button"
                  onClick={() => void runTestCases()}
                  className="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FlaskConical className="w-3.5 h-3.5" /> Run Tests ({visibleTests.length})
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={stopExecution}
              className="px-3.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" /> Stop
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleSubmit()}
            className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" /> Submit Solution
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
            <label className="block text-xs font-semibold text-slate-600 mb-1.5">Standard Input (stdin)</label>
            <textarea
              rows={3}
              value={stdin}
              onChange={(e) => setStdin(e.target.value)}
              placeholder="Optional input lines for input()..."
              className="w-full p-2 text-xs font-mono border border-slate-300 rounded-lg"
            />
          </div>

          <div className="bg-slate-950 text-slate-100 rounded-xl p-3.5 flex-1 flex flex-col">
            <div className="text-[11px] font-semibold uppercase text-slate-400 mb-2">Console Output</div>
            <pre className="text-xs font-mono text-emerald-300 whitespace-pre-wrap flex-1 overflow-y-auto">
              {stdout || (stderr ? "" : "Click 'Run Python' to execute your code in-browser.")}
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
          <div className="text-xs font-semibold text-slate-700 uppercase">Test Case Results</div>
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
                    Expected: {r.expected || "(empty)"} | Got: {r.actual || "(empty)"}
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
