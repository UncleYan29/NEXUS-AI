import {
  LlamaRuntimeConfig,
  NexusAccountProfile,
  NexusAppearanceSettings,
  NexusCapabilities,
  NexusKnowledgeItem,
  NexusMcpServer,
  NexusModelId,
  NexusProject,
  NexusThread,
  NexusToolToggle,
} from '../types/nexus';

export const DEFAULT_CAPABILITIES: NexusCapabilities = {
  creativity: 82,
  reasoning: 90,
  context: 88,
  multimodal: 79,
};

export const DEFAULT_ACCOUNT_PROFILE: NexusAccountProfile = {
  displayName: 'Kaelen Voss',
  handle: '@nexus.operator',
  role: 'Lead Architect',
  sector: 'Sol Sector · Node 247',
  tier: 'SYNTHESIS PRO',
  sessionStatus: 'active',
  customAvatarUrl: null,
};

export const DEFAULT_APPEARANCE: NexusAppearanceSettings = {
  animationsEnabled: true,
  glassTransparency: 48,
  glassBlurPx: 12,
  streamTelemetry: true,
};

export const DEFAULT_LLAMA_CONFIG: LlamaRuntimeConfig = {
  binaryPath: '',
  host: '127.0.0.1',
  port: 8080,
  // -1 = let llama.cpp fit as many layers on the GPU as VRAM allows (current builds' default)
  gpuLayers: -1,
  // Room for the system prompt, history and MCP tool descriptions (tools alone can need thousands of tokens).
  contextSize: 16384,
  temperature: 0.7,
  topP: 0.9,
  topK: 40,
  repeatPenalty: 1.1,
  // Reasoning models spend many tokens thinking before they answer or call a tool.
  maxTokens: 8192,
  threads: 6,
  flashAttention: true,
  // Small reasoning models can think in circles for thousands of tokens; cap it by default.
  thinking: 'limited',
  thinkingBudget: 2048,
};

export const DEFAULT_SECTOR_TELEMETRY = {
  sectorName: 'Sol Sector',
  lat: 19.421,
  lon: 72.113,
  temperatureC: 21,
  weatherLabel: 'Clear Sky',
  windKmh: 12,
  isLiveSynced: false,
  syncToChat: true,
};

export const INITIAL_THREADS: NexusThread[] = [
  {
    id: 'future-of-humanity',
    title: 'The Future of Humanity',
    subtitle: 'Ideas today. A darker, brighter tomorrow.',
    dateLabel: 'Today 22:14',
    messages: [
      {
        id: 'm1',
        role: 'user',
        timestamp: '22:14',
        content: 'What do you think the future of humanity looks like?',
      },
      {
        id: 'm2',
        role: 'assistant',
        timestamp: '22:14',
        feedback: null,
        content:
          "A compelling question. I believe humanity's future will be a synthesis of biological and digital evolution — a time when human creativity, empathy, and curiosity are amplified by advanced AI, neural interfaces, and sustainable technology. We'll face significant challenges, but also extraordinary opportunities to expand what it means to be human.\n\nThe future isn't just about surviving — it's about becoming more: more connected, more aware, and more alive.",
      },
      {
        id: 'm3',
        role: 'user',
        timestamp: '22:15',
        content:
          "That's an inspiring perspective. What do you think are the biggest challenges we'll face?",
      },
    ],
  },
  {
    id: 'art-and-creativity',
    title: 'Art and Creativity',
    subtitle: 'Co-creation between human intuition and machine imagination.',
    dateLabel: 'Today 18:02',
    messages: [
      {
        id: 'ac1',
        role: 'user',
        timestamp: '18:02',
        content: 'How will generative systems reshape visual storytelling and cinema?',
      },
      {
        id: 'ac2',
        role: 'assistant',
        timestamp: '18:02',
        feedback: null,
        content:
          'Generative tools compress the distance between a raw emotional sketch and a fully realized world. Independent creators can now prototype lighting, soundscapes, and architecture in minutes, leaving more room for taste, restraint, and personal voice.',
      },
    ],
  },
  {
    id: 'sustainable-cities',
    title: 'Sustainable Cities',
    subtitle: 'Designing vertical biophilic habitats for 2050.',
    dateLabel: 'Yesterday 21:36',
    messages: [
      {
        id: 'sc1',
        role: 'user',
        timestamp: '21:36',
        content: 'What makes a high-density futuristic city genuinely livable?',
      },
      {
        id: 'sc2',
        role: 'assistant',
        timestamp: '21:36',
        feedback: null,
        content:
          'Closed-loop water and energy microgrids, shaded pedestrian skybridges, quiet electric transit, and abundant vertical canopy ecosystems that cool streets naturally while restoring biodiversity.',
      },
    ],
  },
  {
    id: 'neural-interfaces',
    title: 'Neural Interfaces',
    subtitle: 'Bridging intent, memory, and assistive robotics.',
    dateLabel: 'May 18, 2024',
    messages: [
      {
        id: 'ni1',
        role: 'user',
        timestamp: '19:40',
        content: 'Which non-invasive neural interface breakthroughs matter most right now?',
      },
      {
        id: 'ni2',
        role: 'assistant',
        timestamp: '19:40',
        feedback: null,
        content:
          'High-density surface EMG wristbands and optical neuroimaging decoders are turning subtle motor and speech intent into fluid control signals without surgery, opening immediate breakthroughs for accessibility.',
      },
    ],
  },
  {
    id: 'healthier-planet',
    title: 'A Healthier Planet',
    subtitle: 'Planetary telemetry, ocean restoration, and clean fusion.',
    dateLabel: 'May 15, 2024',
    messages: [
      {
        id: 'hp1',
        role: 'user',
        timestamp: '14:12',
        content: 'How can AI accelerate materials discovery for carbon capture?',
      },
      {
        id: 'hp2',
        role: 'assistant',
        timestamp: '14:12',
        feedback: null,
        content:
          'Graph neural networks and automated lab synthesis can screen millions of metal-organic frameworks in days rather than decades, optimizing selectivity and low-heat regeneration.',
      },
    ],
  },
];

export const EXPLORE_PROMPTS = [
  {
    id: 'exp-1',
    category: 'IDEAS',
    title: 'Post-Scarcity Urban Design',
    prompt:
      'Design a resilient midnight-powered coastal city for 2075 balancing vertical architecture with human community.',
  },
  {
    id: 'exp-2',
    category: 'DISCOVERY',
    title: 'Biological & Digital Synthesis',
    prompt:
      'Explain how adaptive AI companions can strengthen human memory and critical thinking rather than replace them.',
  },
  {
    id: 'exp-3',
    category: 'REAL-WORLD IMPACT',
    title: 'Clean Grid Orchestration',
    prompt:
      'Outline a practical 5-step roadmap for autonomous grid balancing across solar, wind, and solid-state storage.',
  },
  {
    id: 'exp-4',
    category: 'IDEAS',
    title: 'Sol Sector Worldbuilding',
    prompt:
      'Write a vivid atmospheric opening scene set in Sol Sector where humans and synthetic intelligences collaborate.',
  },
];

export const INITIAL_PROJECTS: NexusProject[] = [
  {
    id: 'proj-humanity',
    name: 'Humanity 2050 Synthesis',
    domain: 'Strategic Foresight',
    summary: 'Long-horizon essays exploring ethics, neural symbiosis, and urban culture.',
    threadId: 'future-of-humanity',
  },
  {
    id: 'proj-cities',
    name: 'Arcology Blueprint',
    domain: 'Urban Systems',
    summary: 'Zero-carbon transit corridors and biophilic high-rise microclimates.',
    threadId: 'sustainable-cities',
  },
  {
    id: 'proj-art',
    name: 'Neo-Noir Visual Lab',
    domain: 'Creative Direction',
    summary: 'Atmospheric cinema aesthetics and human-led generative direction.',
    threadId: 'art-and-creativity',
  },
];

/** Cloud models were removed: NEXUS runs local GGUF models only. Kept as an empty list for UI code. */
export const AVAILABLE_MODELS: {
  id: NexusModelId;
  name: string;
  version: string;
  description: string;
}[] = [];

export const INITIAL_KNOWLEDGE: NexusKnowledgeItem[] = [
  {
    id: 'know-1',
    title: 'Sol Sector Telemetry Brief',
    snippet: 'Station coordinates 19.421 N, 72.113 E · Ambient 21 C · Nominal atmospheric index.',
    enabled: true,
  },
  {
    id: 'know-2',
    title: 'Humanity Amplified Charter',
    snippet: 'Prioritize human agency, ethical alignment, empathy, and sustainable planetary outcomes.',
    enabled: true,
  },
  {
    id: 'know-3',
    title: 'Technical Writing Style',
    snippet: 'Prefer crisp paragraphs, concrete examples, and clear structured takeaways.',
    enabled: false,
  },
];

export const INITIAL_TOOLS: NexusToolToggle[] = [
  {
    id: 'tool-synthesis',
    name: 'Deep Synthesis Mode',
    description: 'Connect interdisciplinary insights across biology, technology, and ethics.',
    enabled: true,
  },
  {
    id: 'tool-structured',
    name: 'Structured Takeaways',
    description: 'Include clear numbered action points or trade-off comparisons.',
    enabled: false,
  },
  {
    id: 'tool-concise',
    name: 'Executive Brevity',
    description: 'Keep answers tight under 140 words unless deeper analysis is requested.',
    enabled: false,
  },
];

export const INITIAL_MCP_SERVERS: NexusMcpServer[] = [];

export const FOOTER_QUICK_TOPICS: Record<'IDEAS' | 'DISCOVERY' | 'REAL-WORLD IMPACT', string> = {
  IDEAS: 'Share 3 bold yet grounded ideas on how AI can amplify human creativity over the next decade.',
  DISCOVERY: 'What emerging scientific discovery right now has the highest potential to reshape everyday life?',
  'REAL-WORLD IMPACT':
    'Give concrete real-world examples of AI improving healthcare, climate resilience, and education today.',
};
