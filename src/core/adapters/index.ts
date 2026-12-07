import { AdapterRegistry } from './types';
import { ChatGptAdapter } from './chatgpt';
import { ClaudeAdapter } from './claude';
import { GeminiAdapter } from './gemini';
import { GrokAdapter } from './grok';
import { createExtendedPlatformAdapters } from './extended-platforms';

export * from './types';
export * from './chatgpt';
export * from './claude';
export * from './gemini';
export * from './grok';
export * from './declarative-adapter';
export * from './extended-platforms';

export function createDefaultAdapterRegistry(): AdapterRegistry {
  const registry = new AdapterRegistry();
  registry.register(new ChatGptAdapter());
  registry.register(new ClaudeAdapter());
  registry.register(new GeminiAdapter());
  registry.register(new GrokAdapter());
  for (const ext of createExtendedPlatformAdapters()) {
    registry.register(ext);
  }
  return registry;
}
