/**
 * AI Context backend plugin.
 *
 * Registers app-centric actions with the Backstage Actions Registry so they are
 * exposed through the MCP Actions backend (`/api/mcp-actions/v1`) as MCP tools.
 * Every tool answers a question an AI coding agent would otherwise have to
 * guess: "what is this service connected to?", "does this capability already
 * exist?", "who breaks if I change this API?", "which skills apply here?".
 *
 * Also exports a scaffolder module (`aice:ai-resources:install`) used by the
 * golden-path templates.
 */
export { aiContextPlugin as default } from './plugin';
export { scaffolderModuleAiResources } from './scaffolder';
