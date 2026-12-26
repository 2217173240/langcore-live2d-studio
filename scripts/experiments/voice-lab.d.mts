import type { AgentDriverEngine } from '../../src/engine/agentDriver';

export function mountVoiceLab(engine: AgentDriverEngine, getPetPreviewUrl?: () => string): () => void;
