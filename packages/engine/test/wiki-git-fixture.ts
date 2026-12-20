export const env = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ALLOW_PROTOCOL: "file",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "fetch.fsckObjects",
  GIT_CONFIG_VALUE_0: "true",
};
export function run(where: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "-c", "user.email=demo@example.com", "-c", "user.name=Demo", ...args], {
    cwd: where,
    env: { ...env, PATH: process.env.PATH },
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}
