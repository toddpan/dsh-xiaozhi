import type { Context } from '@deepseek-ai/cordis'
import type { WebServiceConfig } from './types.js'

export async function voiceSessionLocation(ctx: Context, config: WebServiceConfig) {
  const cwd = config.defaultCwd || process.cwd()
  if (!config.defaultWorkspaceTitle) return { cwd }
  const registry = ctx.get('workspaceRegistry') as {
    create(path: string, title: string): Promise<{ id: string }>
  } | undefined
  if (!registry) throw new Error('Harness workspace registry is unavailable')
  const workspace = await registry.create(cwd, config.defaultWorkspaceTitle)
  return { workspaceId: workspace.id }
}
