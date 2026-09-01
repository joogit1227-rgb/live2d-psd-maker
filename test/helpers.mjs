// Mirrors src/cli.mjs PYTHON_COMMAND resolution so tests run on Windows too.
export function pythonCommand() {
  return process.platform === 'win32' ? 'python' : 'python3';
}
