/**
 * Centralized Model-Aware & Platform-Aware Capability Registry (Section 12).
 *
 * UI controls, bulk discovery, interaction state machines, and voice features query
 * this registry dynamically so unsupported actions (e.g., video generation on a
 * text-only platform or direct WebRTC mic injection) are NEVER advertised or attempted.
 */

export type PlatformId =
  | 'chatgpt'
  | 'claude'
  | 'gemini'
  | 'grok'
  | 'deepseek'
  | 'perplexity'
  | 'copilot'
  | 'qwen'
  | 'kimi'
  | 'mistral'
  | 'poe'
  | 'aistudio'
  | 'notebooklm'
  | 'meta'
  | 'zai'
  | 'huggingchat'
  | 'openrouter'
  | 'you'
  | 'phind'
  | 'generic';

export type PlatformPriority = 1 | 2 | 3 | 0;

export type CapabilitySupport =
  | 'fully_supported'
  | 'partially_supported'
  | 'official_export_or_api'
  | 'permitted_browser_interaction'
  | 'requires_user_interaction'
  | 'experimental'
  | 'restricted_by_platform'
  | 'unsupported'
  | 'not_yet_tested';

export type VerificationLevel = 'fixture_verified' | 'live_verified' | 'unverified';

export interface PlatformSurface {
  id: string;
  label: string;
  urlPatterns: string[];
  description: string;
  support: CapabilitySupport;
}

export interface PlatformCapabilities {
  receiveText: CapabilitySupport;
  receiveImages: CapabilitySupport;
  receiveDocuments: CapabilitySupport;
  receiveAudio: CapabilitySupport;
  receiveVideo: CapabilitySupport;
  generateText: CapabilitySupport;
  generateImages: CapabilitySupport;
  generateVideo: CapabilitySupport;
  generateAudio: CapabilitySupport;
  downloadableFiles: CapabilitySupport;
  generateApplications: CapabilitySupport;
  createArtifacts: CapabilitySupport;
  longConversations: CapabilitySupport;
  projectKnowledge: CapabilitySupport;
  researchMode: CapabilitySupport;
  nativeVoiceCapture: CapabilitySupport;
  nativeVoiceInjection: CapabilitySupport;
  conversationBranching: CapabilitySupport;
  conversationExport: CapabilitySupport;
  projectExport: CapabilitySupport;
}

export interface PlatformConstraints {
  supportedUploadFormats: string[];
  maxAttachmentSizeMb?: number;
  maxAttachmentsPerPrompt?: number;
  notes: string;
}

export interface PlatformDescriptor {
  id: PlatformId;
  name: string;
  priority: PlatformPriority;
  hosts: string[];
  optionalHostPermissions: string[];
  attachmentHostAllowlist: string[];
  officialExportFormats: string[];
  surfaces: PlatformSurface[];
  capabilities: PlatformCapabilities;
  constraints: PlatformConstraints;
  verificationLevel: VerificationLevel;
  lastVerifiedDate: string;
  knownLimitations: string[];
}

const DEFAULT_LIMITED_CAPS: PlatformCapabilities = {
  receiveText: 'requires_user_interaction',
  receiveImages: 'experimental',
  receiveDocuments: 'experimental',
  receiveAudio: 'unsupported',
  receiveVideo: 'unsupported',
  generateText: 'permitted_browser_interaction',
  generateImages: 'unsupported',
  generateVideo: 'unsupported',
  generateAudio: 'unsupported',
  downloadableFiles: 'partially_supported',
  generateApplications: 'unsupported',
  createArtifacts: 'unsupported',
  longConversations: 'partially_supported',
  projectKnowledge: 'unsupported',
  researchMode: 'unsupported',
  nativeVoiceCapture: 'unsupported',
  nativeVoiceInjection: 'restricted_by_platform',
  conversationBranching: 'unsupported',
  conversationExport: 'experimental',
  projectExport: 'unsupported',
};

export const PLATFORM_REGISTRY: Record<PlatformId, PlatformDescriptor> = {
  chatgpt: {
    id: 'chatgpt',
    name: 'ChatGPT',
    priority: 1,
    hosts: ['chatgpt.com', 'chat.openai.com'],
    optionalHostPermissions: [
      'https://chatgpt.com/*',
      'https://chat.openai.com/*',
      'https://*.oaiusercontent.com/*',
    ],
    attachmentHostAllowlist: ['chatgpt.com', 'chat.openai.com', 'oaiusercontent.com'],
    officialExportFormats: ['chatgpt-conversations-json'],
    surfaces: [
      { id: 'chat', label: 'Standard Chat', urlPatterns: ['/c/', '/'], description: 'Standard threaded conversations', support: 'permitted_browser_interaction' },
      { id: 'projects', label: 'Projects', urlPatterns: ['/g/g-p-'], description: 'Project instructions, files & linked threads', support: 'partially_supported' },
      { id: 'canvas', label: 'Canvas', urlPatterns: ['/c/'], description: 'Side-by-side document & code editor', support: 'permitted_browser_interaction' },
      { id: 'codex', label: 'Codex Workspace', urlPatterns: ['/codex'], description: 'Coding task sessions & diff outputs', support: 'experimental' },
      { id: 'share', label: 'Shared Link', urlPatterns: ['/share/'], description: 'Read-only shared conversation page', support: 'permitted_browser_interaction' },
    ],
    capabilities: {
      receiveText: 'requires_user_interaction',
      receiveImages: 'requires_user_interaction',
      receiveDocuments: 'requires_user_interaction',
      receiveAudio: 'unsupported',
      receiveVideo: 'unsupported',
      generateText: 'permitted_browser_interaction',
      generateImages: 'partially_supported',
      generateVideo: 'unsupported',
      generateAudio: 'partially_supported',
      downloadableFiles: 'partially_supported',
      generateApplications: 'partially_supported',
      createArtifacts: 'permitted_browser_interaction',
      longConversations: 'permitted_browser_interaction',
      projectKnowledge: 'partially_supported',
      researchMode: 'permitted_browser_interaction',
      nativeVoiceCapture: 'partially_supported',
      nativeVoiceInjection: 'restricted_by_platform',
      conversationBranching: 'permitted_browser_interaction',
      conversationExport: 'official_export_or_api',
      projectExport: 'partially_supported',
    },
    constraints: {
      supportedUploadFormats: ['pdf', 'docx', 'pptx', 'xlsx', 'csv', 'txt', 'md', 'json', 'png', 'jpg', 'webp', 'py', 'js', 'ts', 'zip'],
      maxAttachmentSizeMb: 512,
      maxAttachmentsPerPrompt: 10,
      notes: 'Uses DOM virtualization on long threads; official Settings -> Data Controls export provides complete account JSON.',
    },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: [
      'Direct WebRTC microphone injection into ChatGPT Voice is restricted by browser isolation and platform policy.',
      'Expired signed oaiusercontent.com download URLs are flagged as file_unavailable rather than fabricated.',
    ],
  },

  claude: {
    id: 'claude',
    name: 'Claude',
    priority: 1,
    hosts: ['claude.ai'],
    optionalHostPermissions: ['https://claude.ai/*'],
    attachmentHostAllowlist: ['claude.ai', 'anthropic.com'],
    officialExportFormats: ['claude-conversations-json', 'claude-projects-json'],
    surfaces: [
      { id: 'chat', label: 'Standard Chat', urlPatterns: ['/chat/'], description: 'Standard Claude conversations', support: 'permitted_browser_interaction' },
      { id: 'projects', label: 'Projects', urlPatterns: ['/project/'], description: 'Project instructions, knowledge files & conversations', support: 'permitted_browser_interaction' },
      { id: 'artifacts', label: 'Artifacts', urlPatterns: ['/chat/'], description: 'React, HTML, SVG, Mermaid, code & document artifacts with revisions', support: 'permitted_browser_interaction' },
      { id: 'design', label: 'Claude Design / Cowork', urlPatterns: ['/design', '/cowork', '/code'], description: 'Task-oriented workspace surfaces', support: 'experimental' },
    ],
    capabilities: {
      receiveText: 'requires_user_interaction',
      receiveImages: 'requires_user_interaction',
      receiveDocuments: 'requires_user_interaction',
      receiveAudio: 'unsupported',
      receiveVideo: 'unsupported',
      generateText: 'permitted_browser_interaction',
      generateImages: 'unsupported',
      generateVideo: 'unsupported',
      generateAudio: 'unsupported',
      downloadableFiles: 'partially_supported',
      generateApplications: 'permitted_browser_interaction',
      createArtifacts: 'permitted_browser_interaction',
      longConversations: 'permitted_browser_interaction',
      projectKnowledge: 'permitted_browser_interaction',
      researchMode: 'permitted_browser_interaction',
      nativeVoiceCapture: 'partially_supported',
      nativeVoiceInjection: 'restricted_by_platform',
      conversationBranching: 'permitted_browser_interaction',
      conversationExport: 'official_export_or_api',
      projectExport: 'official_export_or_api',
    },
    constraints: {
      supportedUploadFormats: ['pdf', 'docx', 'csv', 'txt', 'md', 'html', 'json', 'png', 'jpg', 'webp', 'gif', 'py', 'ts', 'tsx', 'rs', 'go'],
      maxAttachmentSizeMb: 30,
      maxAttachmentsPerPrompt: 20,
      notes: 'Transcript scroller may use column-reverse (negative scrollTop); Artifacts render in sandboxed iframes and must never execute inside extension context.',
    },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: [
      'Interactive React/HTML artifacts are saved as original source code + sandboxed preview metadata, never executed in privileged extension context.',
      'Project files without visible download links are recorded honestly as metadata_only or reconstructed_from_text.',
    ],
  },

  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    priority: 1,
    hosts: ['gemini.google.com'],
    optionalHostPermissions: ['https://gemini.google.com/*'],
    attachmentHostAllowlist: ['gemini.google.com', 'googleusercontent.com', 'gstatic.com'],
    officialExportFormats: ['google-takeout-gemini-json'],
    surfaces: [
      { id: 'chat', label: 'Standard Chat', urlPatterns: ['/app'], description: 'Gemini web chat conversations', support: 'permitted_browser_interaction' },
      { id: 'gems', label: 'Gems', urlPatterns: ['/gem/'], description: 'Custom Gems instructions & chats', support: 'partially_supported' },
      { id: 'canvas', label: 'Canvas', urlPatterns: ['/app'], description: 'Document & web app preview canvas', support: 'permitted_browser_interaction' },
      { id: 'live', label: 'Gemini Live', urlPatterns: ['/app'], description: 'Spoken live voice experience', support: 'partially_supported' },
    ],
    capabilities: {
      receiveText: 'requires_user_interaction',
      receiveImages: 'requires_user_interaction',
      receiveDocuments: 'requires_user_interaction',
      receiveAudio: 'requires_user_interaction',
      receiveVideo: 'requires_user_interaction',
      generateText: 'permitted_browser_interaction',
      generateImages: 'partially_supported',
      generateVideo: 'partially_supported',
      generateAudio: 'partially_supported',
      downloadableFiles: 'partially_supported',
      generateApplications: 'partially_supported',
      createArtifacts: 'permitted_browser_interaction',
      longConversations: 'permitted_browser_interaction',
      projectKnowledge: 'partially_supported',
      researchMode: 'permitted_browser_interaction',
      nativeVoiceCapture: 'partially_supported',
      nativeVoiceInjection: 'restricted_by_platform',
      conversationBranching: 'partially_supported',
      conversationExport: 'official_export_or_api',
      projectExport: 'partially_supported',
    },
    constraints: {
      supportedUploadFormats: ['pdf', 'docx', 'txt', 'md', 'csv', 'png', 'jpg', 'webp', 'mp3', 'wav', 'mp4', 'webm'],
      maxAttachmentSizeMb: 100,
      maxAttachmentsPerPrompt: 10,
      notes: 'Uses custom web components (<user-query>, <model-response>, <rich-textarea>) with Quill contenteditable editor.',
    },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: [
      'Cross-origin Google Drive embeds cannot be downloaded silently without Drive OAuth; marked metadata_only.',
      'Gemini Live direct WebRTC audio injection is restricted; tab audio output capture + local STT/text fallback is supported.',
    ],
  },

  grok: {
    id: 'grok',
    name: 'Grok',
    priority: 1,
    hosts: ['grok.com', 'x.com'],
    optionalHostPermissions: ['https://grok.com/*', 'https://x.com/i/grok*'],
    attachmentHostAllowlist: ['grok.com', 'x.com', 'pbs.twimg.com', 'x.ai'],
    officialExportFormats: ['grok-export-json'],
    surfaces: [
      { id: 'chat', label: 'Grok Chat', urlPatterns: ['/chat/', '/c/', '/i/grok'], description: 'Standard Grok conversations', support: 'permitted_browser_interaction' },
      { id: 'projects', label: 'Projects', urlPatterns: ['/project/'], description: 'Grok workspace projects', support: 'experimental' },
      { id: 'imagine', label: 'Image & Video Gen', urlPatterns: ['/imagine', '/'], description: 'Generated images and videos when exposed', support: 'partially_supported' },
    ],
    capabilities: {
      receiveText: 'requires_user_interaction',
      receiveImages: 'requires_user_interaction',
      receiveDocuments: 'requires_user_interaction',
      receiveAudio: 'unsupported',
      receiveVideo: 'unsupported',
      generateText: 'permitted_browser_interaction',
      generateImages: 'partially_supported',
      generateVideo: 'partially_supported',
      generateAudio: 'partially_supported',
      downloadableFiles: 'partially_supported',
      generateApplications: 'partially_supported',
      createArtifacts: 'partially_supported',
      longConversations: 'permitted_browser_interaction',
      projectKnowledge: 'experimental',
      researchMode: 'permitted_browser_interaction',
      nativeVoiceCapture: 'partially_supported',
      nativeVoiceInjection: 'restricted_by_platform',
      conversationBranching: 'partially_supported',
      conversationExport: 'permitted_browser_interaction',
      projectExport: 'experimental',
    },
    constraints: {
      supportedUploadFormats: ['pdf', 'txt', 'md', 'csv', 'json', 'png', 'jpg', 'webp'],
      maxAttachmentSizeMb: 50,
      notes: 'Supports both standalone grok.com and x.com/i/grok routes; signed media links may expire rapidly.',
    },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: [
      'Signed media CDN links may expire; download immediately during extraction or mark file_unavailable.',
    ],
  },

  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    priority: 2,
    hosts: ['chat.deepseek.com'],
    optionalHostPermissions: ['https://chat.deepseek.com/*'],
    attachmentHostAllowlist: ['chat.deepseek.com', 'deepseek.com'],
    officialExportFormats: ['deepseek-conversations-json'],
    surfaces: [{ id: 'chat', label: 'DeepSeek Chat', urlPatterns: ['/a/chat/'], description: 'Chat & visible DeepThink reasoning blocks', support: 'permitted_browser_interaction' }],
    capabilities: {
      ...DEFAULT_LIMITED_CAPS,
      receiveDocuments: 'requires_user_interaction',
      receiveImages: 'requires_user_interaction',
      conversationExport: 'official_export_or_api',
      longConversations: 'permitted_browser_interaction',
      conversationBranching: 'partially_supported',
    },
    constraints: { supportedUploadFormats: ['pdf', 'txt', 'md', 'docx', 'csv', 'py', 'js', 'ts', 'png', 'jpg'], notes: 'Preserves user-visible DeepThink blocks distinctly as thinking ContentBlocks.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['No Projects/Workspaces surface currently exposed.'],
  },

  perplexity: {
    id: 'perplexity',
    name: 'Perplexity',
    priority: 2,
    hosts: ['perplexity.ai', 'www.perplexity.ai'],
    optionalHostPermissions: ['https://perplexity.ai/*', 'https://www.perplexity.ai/*'],
    attachmentHostAllowlist: ['perplexity.ai', 'www.perplexity.ai'],
    officialExportFormats: [],
    surfaces: [
      { id: 'search', label: 'Search Thread', urlPatterns: ['/search/'], description: 'Research threads with inline citations', support: 'permitted_browser_interaction' },
      { id: 'spaces', label: 'Spaces', urlPatterns: ['/spaces/'], description: 'Topic Spaces & sources', support: 'partially_supported' },
    ],
    capabilities: {
      ...DEFAULT_LIMITED_CAPS,
      receiveDocuments: 'requires_user_interaction',
      receiveImages: 'requires_user_interaction',
      researchMode: 'permitted_browser_interaction',
      projectKnowledge: 'partially_supported',
      projectExport: 'partially_supported',
      conversationExport: 'permitted_browser_interaction',
    },
    constraints: { supportedUploadFormats: ['pdf', 'txt', 'md', 'csv', 'png', 'jpg'], notes: 'Preserves structured citation links and numbered source cards.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Lexical editor requires synthetic InputEvent dispatch for prompt preparation.'],
  },

  copilot: {
    id: 'copilot',
    name: 'Microsoft Copilot',
    priority: 2,
    hosts: ['copilot.microsoft.com', 'm365.cloud.microsoft'],
    optionalHostPermissions: ['https://copilot.microsoft.com/*', 'https://m365.cloud.microsoft/*'],
    attachmentHostAllowlist: ['copilot.microsoft.com', 'm365.cloud.microsoft'],
    officialExportFormats: [],
    surfaces: [{ id: 'chat', label: 'Copilot Chat', urlPatterns: ['/'], description: 'Consumer & M365 Copilot chat', support: 'experimental' }],
    capabilities: {
      ...DEFAULT_LIMITED_CAPS,
      nativeVoiceCapture: 'experimental',
      projectKnowledge: 'restricted_by_platform',
    },
    constraints: { supportedUploadFormats: ['pdf', 'docx', 'pptx', 'xlsx', 'png', 'jpg'], notes: 'Enterprise M365 tenants may enforce DLP restrictions.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Enterprise M365 DLP policies may restrict downloads or DOM access.'],
  },

  qwen: {
    id: 'qwen',
    name: 'Qwen Chat',
    priority: 2,
    hosts: ['chat.qwen.ai'],
    optionalHostPermissions: ['https://chat.qwen.ai/*'],
    attachmentHostAllowlist: ['chat.qwen.ai', 'qwen.ai'],
    officialExportFormats: [],
    surfaces: [{ id: 'chat', label: 'Qwen Chat', urlPatterns: ['/c/'], description: 'Conversations, artifacts & code', support: 'permitted_browser_interaction' }],
    capabilities: {
      ...DEFAULT_LIMITED_CAPS,
      createArtifacts: 'partially_supported',
      generateImages: 'partially_supported',
      conversationExport: 'permitted_browser_interaction',
    },
    constraints: { supportedUploadFormats: ['pdf', 'txt', 'md', 'docx', 'png', 'jpg'], notes: 'Standard textarea composer.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Artifacts panel layout varies across Qwen model versions.'],
  },

  kimi: {
    id: 'kimi',
    name: 'Kimi',
    priority: 2,
    hosts: ['kimi.moonshot.cn', 'kimi.com'],
    optionalHostPermissions: ['https://kimi.moonshot.cn/*', 'https://kimi.com/*'],
    attachmentHostAllowlist: ['kimi.moonshot.cn', 'kimi.com'],
    officialExportFormats: [],
    surfaces: [{ id: 'chat', label: 'Kimi Chat', urlPatterns: ['/chat/'], description: 'Long-context chat & document uploads', support: 'experimental' }],
    capabilities: { ...DEFAULT_LIMITED_CAPS, longConversations: 'permitted_browser_interaction' },
    constraints: { supportedUploadFormats: ['pdf', 'docx', 'txt', 'md', 'xlsx', 'pptx'], notes: 'Long-context document workflows.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Regional domain variance (kimi.moonshot.cn vs kimi.com).'],
  },

  mistral: {
    id: 'mistral',
    name: 'Mistral Le Chat',
    priority: 2,
    hosts: ['chat.mistral.ai'],
    optionalHostPermissions: ['https://chat.mistral.ai/*'],
    attachmentHostAllowlist: ['chat.mistral.ai', 'mistral.ai'],
    officialExportFormats: [],
    surfaces: [{ id: 'chat', label: 'Le Chat', urlPatterns: ['/chat/'], description: 'Le Chat conversations & Canvas', support: 'permitted_browser_interaction' }],
    capabilities: {
      ...DEFAULT_LIMITED_CAPS,
      createArtifacts: 'partially_supported',
      researchMode: 'partially_supported',
      conversationExport: 'permitted_browser_interaction',
    },
    constraints: { supportedUploadFormats: ['pdf', 'txt', 'md', 'png', 'jpg'], notes: 'ProseMirror composer.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Canvas revision export depends on open panel state.'],
  },

  poe: {
    id: 'poe',
    name: 'Poe',
    priority: 2,
    hosts: ['poe.com'],
    optionalHostPermissions: ['https://poe.com/*'],
    attachmentHostAllowlist: ['poe.com', 'pfst.cf2.poecdn.net'],
    officialExportFormats: [],
    surfaces: [{ id: 'chat', label: 'Poe Bot Chat', urlPatterns: ['/chat/'], description: 'Multi-model bot chats', support: 'experimental' }],
    capabilities: { ...DEFAULT_LIMITED_CAPS, generateImages: 'partially_supported' },
    constraints: { supportedUploadFormats: ['pdf', 'txt', 'md', 'png', 'jpg'], notes: 'Captures bot/model name per turn when exposed.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Virtualized chat container uses hashed CSS module classes; semantic fallbacks required.'],
  },

  aistudio: {
    id: 'aistudio',
    name: 'Google AI Studio',
    priority: 2,
    hosts: ['aistudio.google.com'],
    optionalHostPermissions: ['https://aistudio.google.com/*'],
    attachmentHostAllowlist: ['aistudio.google.com', 'googleusercontent.com'],
    officialExportFormats: ['aistudio-prompt-json'],
    surfaces: [{ id: 'prompts', label: 'Prompt Workspace', urlPatterns: ['/prompts/'], description: 'Prompt turns, system instructions & multimodal media', support: 'permitted_browser_interaction' }],
    capabilities: {
      ...DEFAULT_LIMITED_CAPS,
      receiveAudio: 'requires_user_interaction',
      receiveVideo: 'requires_user_interaction',
      conversationExport: 'official_export_or_api',
      projectKnowledge: 'partially_supported',
    },
    constraints: { supportedUploadFormats: ['pdf', 'txt', 'md', 'png', 'jpg', 'mp3', 'wav', 'mp4', 'webm'], notes: 'Supports native audio/video uploads and Google Drive JSON export.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Drive-backed prompt files require user export or visible DOM turn expansion.'],
  },

  notebooklm: {
    id: 'notebooklm',
    name: 'Google NotebookLM',
    priority: 2,
    hosts: ['notebooklm.google.com'],
    optionalHostPermissions: ['https://notebooklm.google.com/*'],
    attachmentHostAllowlist: ['notebooklm.google.com', 'googleusercontent.com'],
    officialExportFormats: [],
    surfaces: [{ id: 'notebook', label: 'Notebook Workspace', urlPatterns: ['/notebook/'], description: 'Source-grounded chats, Studio notes & Audio Overviews', support: 'experimental' }],
    capabilities: {
      ...DEFAULT_LIMITED_CAPS,
      projectKnowledge: 'partially_supported',
      projectExport: 'experimental',
      generateAudio: 'partially_supported',
      nativeVoiceCapture: 'partially_supported',
      researchMode: 'permitted_browser_interaction',
    },
    constraints: { supportedUploadFormats: ['pdf', 'txt', 'md', 'mp3', 'wav'], notes: 'Audio Overviews can be captured/saved when exposed by the Studio panel.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['NotebookLM chat history resets per session unless explicitly saved as Studio notes.'],
  },

  meta: {
    id: 'meta',
    name: 'Meta AI',
    priority: 3,
    hosts: ['meta.ai', 'www.meta.ai'],
    optionalHostPermissions: ['https://meta.ai/*', 'https://www.meta.ai/*'],
    attachmentHostAllowlist: ['meta.ai', 'www.meta.ai', 'fbcdn.net'],
    officialExportFormats: [],
    surfaces: [{ id: 'chat', label: 'Meta AI Chat', urlPatterns: ['/'], description: 'Web conversations & generated images', support: 'experimental' }],
    capabilities: { ...DEFAULT_LIMITED_CAPS, generateImages: 'experimental' },
    constraints: { supportedUploadFormats: ['png', 'jpg', 'webp'], notes: 'Lexical composer.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Experimental adapter; DOM class names rotate frequently.'],
  },

  zai: {
    id: 'zai',
    name: 'Z.ai',
    priority: 3,
    hosts: ['chat.z.ai'],
    optionalHostPermissions: ['https://chat.z.ai/*'],
    attachmentHostAllowlist: ['chat.z.ai', 'z.ai'],
    officialExportFormats: [],
    surfaces: [{ id: 'chat', label: 'Z.ai Chat', urlPatterns: ['/'], description: 'Chat & code blocks', support: 'experimental' }],
    capabilities: { ...DEFAULT_LIMITED_CAPS, createArtifacts: 'experimental' },
    constraints: { supportedUploadFormats: ['pdf', 'txt', 'md', 'png', 'jpg'], notes: 'Standard textarea#chat-input.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Experimental adapter.'],
  },

  huggingchat: {
    id: 'huggingchat',
    name: 'HuggingChat',
    priority: 3,
    hosts: ['huggingface.co'],
    optionalHostPermissions: ['https://huggingface.co/chat/*'],
    attachmentHostAllowlist: ['huggingface.co'],
    officialExportFormats: [],
    surfaces: [{ id: 'chat', label: 'HuggingChat', urlPatterns: ['/chat/'], description: 'Open-source model chat threads', support: 'experimental' }],
    capabilities: { ...DEFAULT_LIMITED_CAPS, conversationExport: 'permitted_browser_interaction' },
    constraints: { supportedUploadFormats: ['txt', 'md', 'pdf', 'png', 'jpg'], notes: 'Open-source SvelteKit frontend.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Scoped strictly to /chat/* path on huggingface.co.'],
  },

  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter Chat',
    priority: 3,
    hosts: ['openrouter.ai'],
    optionalHostPermissions: ['https://openrouter.ai/chat*'],
    attachmentHostAllowlist: ['openrouter.ai'],
    officialExportFormats: [],
    surfaces: [{ id: 'chat', label: 'OpenRouter Chatroom', urlPatterns: ['/chat'], description: 'Multi-model side-by-side chatroom', support: 'experimental' }],
    capabilities: { ...DEFAULT_LIMITED_CAPS, conversationBranching: 'partially_supported' },
    constraints: { supportedUploadFormats: ['txt', 'md', 'pdf', 'png', 'jpg'], notes: 'Captures parallel model responses with authorModel metadata.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Scoped strictly to /chat path on openrouter.ai.'],
  },

  you: {
    id: 'you',
    name: 'You.com',
    priority: 3,
    hosts: ['you.com'],
    optionalHostPermissions: ['https://you.com/*'],
    attachmentHostAllowlist: ['you.com'],
    officialExportFormats: [],
    surfaces: [{ id: 'chat', label: 'You.com Research', urlPatterns: ['/search'], description: 'Search-grounded AI chat with citations', support: 'experimental' }],
    capabilities: { ...DEFAULT_LIMITED_CAPS, researchMode: 'partially_supported' },
    constraints: { supportedUploadFormats: ['pdf', 'txt', 'png', 'jpg'], notes: 'Captures web search citations.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Experimental adapter.'],
  },

  phind: {
    id: 'phind',
    name: 'Phind',
    priority: 3,
    hosts: ['phind.com', 'www.phind.com'],
    optionalHostPermissions: ['https://phind.com/*', 'https://www.phind.com/*'],
    attachmentHostAllowlist: ['phind.com', 'www.phind.com'],
    officialExportFormats: [],
    surfaces: [{ id: 'search', label: 'Phind Developer Q&A', urlPatterns: ['/search', '/agent'], description: 'Developer answers with code & citations', support: 'experimental' }],
    capabilities: { ...DEFAULT_LIMITED_CAPS, researchMode: 'partially_supported' },
    constraints: { supportedUploadFormats: ['txt', 'md', 'png', 'jpg'], notes: 'Preserves code blocks and source citations.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Experimental adapter.'],
  },

  generic: {
    id: 'generic',
    name: 'Generic Web Page',
    priority: 0,
    hosts: [],
    optionalHostPermissions: [],
    attachmentHostAllowlist: [],
    officialExportFormats: ['generic-messages-json', 'generic-jsonl'],
    surfaces: [{ id: 'page', label: 'Current Active Tab', urlPatterns: ['/'], description: 'User-initiated fallback extraction (explicitly marked partial/unverified)', support: 'partially_supported' }],
    capabilities: {
      ...DEFAULT_LIMITED_CAPS,
      receiveText: 'unsupported',
      receiveImages: 'unsupported',
      receiveDocuments: 'unsupported',
      conversationExport: 'partially_supported',
    },
    constraints: { supportedUploadFormats: [], notes: 'Fallback only; never claims full completeness.' },
    verificationLevel: 'fixture_verified',
    lastVerifiedDate: '2026-12-07',
    knownLimitations: ['Heuristic extraction only; completeness is always reported as unverified or partial.'],
  },
};

export function detectPlatformFromUrl(rawUrl: string): PlatformId {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return 'generic';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return 'generic';
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const path = url.pathname.toLowerCase();

  if (host === 'chatgpt.com' || host === 'chat.openai.com') return 'chatgpt';
  if (host === 'claude.ai') return 'claude';
  if (host === 'gemini.google.com') return 'gemini';
  if (host === 'grok.com' || (host === 'x.com' && path.startsWith('/i/grok'))) return 'grok';
  if (host === 'chat.deepseek.com') return 'deepseek';
  if (host === 'perplexity.ai' || host === 'www.perplexity.ai') return 'perplexity';
  if (host === 'copilot.microsoft.com' || host === 'm365.cloud.microsoft') return 'copilot';
  if (host === 'chat.qwen.ai') return 'qwen';
  if (host === 'kimi.moonshot.cn' || host === 'kimi.com') return 'kimi';
  if (host === 'chat.mistral.ai') return 'mistral';
  if (host === 'poe.com') return 'poe';
  if (host === 'aistudio.google.com') return 'aistudio';
  if (host === 'notebooklm.google.com') return 'notebooklm';
  if (host === 'meta.ai' || host === 'www.meta.ai') return 'meta';
  if (host === 'chat.z.ai') return 'zai';
  if (host === 'huggingface.co' && path.startsWith('/chat')) return 'huggingchat';
  if (host === 'openrouter.ai' && path.startsWith('/chat')) return 'openrouter';
  if (host === 'you.com') return 'you';
  if (host === 'phind.com' || host === 'www.phind.com') return 'phind';

  return 'generic';
}

export function getPlatformDescriptor(id: PlatformId): PlatformDescriptor {
  return PLATFORM_REGISTRY[id];
}

export function listPlatformsByPriority(): PlatformDescriptor[] {
  return Object.values(PLATFORM_REGISTRY)
    .filter((p) => p.id !== 'generic')
    .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
}

export function isCapabilityAvailable(support: CapabilitySupport): boolean {
  return (
    support === 'fully_supported' ||
    support === 'partially_supported' ||
    support === 'official_export_or_api' ||
    support === 'permitted_browser_interaction' ||
    support === 'requires_user_interaction' ||
    support === 'experimental'
  );
}

/**
 * Strict HTTPS attachment download URL allowlist per platform (inspired by ChatVault's
 * security invariant): prevents credentialed fetches to arbitrary/injected origins.
 */
export function isAllowedAttachmentUrlForPlatform(platform: PlatformId, rawUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (u.protocol === 'blob:' || u.protocol === 'data:') {
    // Only allow safe in-page blob/data URLs for images/media/text (never javascript:)
    if (u.protocol === 'data:' && /^data:text\/html|^data:application\/javascript/i.test(rawUrl.trim())) {
      return false;
    }
    return true;
  }
  if (u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const allowlist = PLATFORM_REGISTRY[platform].attachmentHostAllowlist;
  return allowlist.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}
