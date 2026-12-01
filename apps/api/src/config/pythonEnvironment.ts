import path from "node:path";

export function pythonEnvironment(executable: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" };
  for (const name of ["SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "HOME"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const bin = path.dirname(executable);
  const condaRoot = path.basename(bin).toLowerCase() === "scripts" ? path.dirname(bin) : bin;
  const system = env.SystemRoot ? [path.join(env.SystemRoot, "System32"), env.SystemRoot] : ["/usr/bin", "/bin"];
  const pythonPaths = path.isAbsolute(executable) ? [bin, path.join(condaRoot, "Library", "bin")] : [];
  // A command name needs PATH for resolution. Absolute interpreters use their own runtime and OS directories.
  env.PATH = path.isAbsolute(executable)
    ? [...pythonPaths, ...system].join(path.delimiter)
    : process.env.PATH;
  return env;
}
