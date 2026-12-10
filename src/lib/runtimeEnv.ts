/**
 * Runtime environment guards enforcing strict separation between testing/sandbox
 * utilities and production client data.
 *
 * Production builds (import.meta.env.PROD === true) ALWAYS disable synthetic demo
 * company seeding, sample lead loading, and Super Admin workspace-testing shortcuts,
 * regardless of client flags.
 */

export interface SandboxEnvLike {
  PROD?: boolean;
  VITE_ENABLE_SANDBOX_TOOLS?: string;
}

export function isSandboxToolsEnabled(envOverride?: SandboxEnvLike): boolean {
  const env: SandboxEnvLike =
    envOverride ??
    ((import.meta as unknown as { env?: SandboxEnvLike }).env || {});

  if (env.PROD === true) {
    return false;
  }

  return env.VITE_ENABLE_SANDBOX_TOOLS === 'true';
}
