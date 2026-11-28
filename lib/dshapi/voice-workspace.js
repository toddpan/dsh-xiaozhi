export async function voiceSessionLocation(ctx, config) {
    const cwd = config.defaultCwd || process.cwd();
    if (!config.defaultWorkspaceTitle)
        return { cwd };
    const registry = ctx.get('workspaceRegistry');
    if (!registry)
        throw new Error('Harness workspace registry is unavailable');
    const workspace = await registry.create(cwd, config.defaultWorkspaceTitle);
    return { workspaceId: workspace.id };
}
