/// <reference lib="webworker" />

interface RunCodeMessage {
  type: "run";
  code: string;
  stdin?: string;
}

interface PyodideInterface {
  runPythonAsync: (code: string) => Promise<unknown>;
  globals: { set: (name: string, value: unknown) => void };
}

let pyodidePromise: Promise<PyodideInterface> | null = null;

async function getPyodide(): Promise<PyodideInterface> {
  if (!pyodidePromise) {
    pyodidePromise = (async () => {
      // Load Pyodide WebAssembly runtime dynamically inside the isolated worker
      const pyodideUrl = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.mjs";
      const pyodideMod = (await import(/* @vite-ignore */ pyodideUrl)) as {
        loadPyodide: (opts: { indexURL: string }) => Promise<PyodideInterface>;
      };
      return pyodideMod.loadPyodide({
        indexURL: "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/",
      });
    })();
  }
  return pyodidePromise;
}

self.onmessage = async (event: MessageEvent<RunCodeMessage>) => {
  if (event.data.type !== "run") return;

  const startedAt = performance.now();
  try {
    self.postMessage({ type: "status", message: "Loading Python runtime (Pyodide)..." });
    const pyodide = await getPyodide();

    pyodide.globals.set("__user_code__", event.data.code);
    pyodide.globals.set("__user_stdin__", event.data.stdin ?? "");

    const harness = `
import io, sys, traceback

_stdout = io.StringIO()
_stderr = io.StringIO()
_stdin = io.StringIO(__user_stdin__)
_orig_out, _orig_err, _orig_in = sys.stdout, sys.stderr, sys.stdin
sys.stdout, sys.stderr, sys.stdin = _stdout, _stderr, _stdin
_exit_code = 0
try:
    exec(compile(__user_code__, "<student_code.py>", "exec"), {})
except SystemExit as e:
    _exit_code = int(e.code) if isinstance(e.code, int) else 0
except Exception:
    _exit_code = 1
    traceback.print_exc(file=_stderr)
finally:
    sys.stdout, sys.stderr, sys.stdin = _orig_out, _orig_err, _orig_in

(_stdout.getvalue(), _stderr.getvalue(), _exit_code)
`;

    const resultProxy = (await pyodide.runPythonAsync(harness)) as {
      toJs: () => [string, string, number];
      destroy?: () => void;
    };
    const [stdout, stderr, exitCode] = resultProxy.toJs();
    resultProxy.destroy?.();

    self.postMessage({
      type: "result",
      stdout,
      stderr,
      exitCode,
      executionTimeMs: Math.round(performance.now() - startedAt),
    });
  } catch (err) {
    self.postMessage({
      type: "result",
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      exitCode: 1,
      executionTimeMs: Math.round(performance.now() - startedAt),
    });
  }
};
