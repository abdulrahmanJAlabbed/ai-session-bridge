import { createDefaultAdapterRegistry } from '@/core/adapters';
import { InteractionStateMachine, type InteractionRequest } from '@/core/interaction/state-machine';

declare global {
  interface Window {
    __AI_SESSION_BRIDGE_EXTRACTOR__?: {
      extract: () => Promise<unknown>;
      discover: () => unknown;
      diagnose: () => unknown;
      interact: (req: InteractionRequest) => Promise<unknown>;
    };
  }
}

export default defineUnlistedScript(() => {
  const registry = createDefaultAdapterRegistry();
  const stateMachine = new InteractionStateMachine();

  window.__AI_SESSION_BRIDGE_EXTRACTOR__ = {
    async extract() {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) throw new Error('No adapter available for current page.');
      const conversation = await adapter.extractConversation({
        doc: document,
        url: location.href,
        stepDelayMs: 140,
      });
      const projects = adapter.discoverProjects(document, location.href);
      return {
        platform: adapter.id,
        surface: adapter.detectSurface(location.href, document),
        conversation,
        projects,
      };
    },
    discover() {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) return { platform: 'generic', conversations: [], projects: [] };
      return {
        platform: adapter.id,
        surface: adapter.detectSurface(location.href, document),
        conversations: adapter.discoverConversations(document, location.href),
        projects: adapter.discoverProjects(document, location.href),
      };
    },
    diagnose() {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) return { platform: 'generic', ok: false, message: 'No adapter registered' };
      return adapter.runDiagnostics(document, location.href);
    },
    async interact(req: InteractionRequest) {
      const adapter = registry.resolveForUrl(location.href, document);
      if (!adapter) throw new Error('No adapter available for interaction.');
      return stateMachine.executeInDocument(document, adapter, req);
    },
  };
});
