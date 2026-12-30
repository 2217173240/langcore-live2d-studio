import type { AgentDriverEngine } from '../../src/engine/agentDriver';

export type VoiceLabHostHooks = {
  setFocusPoint?: (focus: {
    viewRevision: number;
    space: 'screen-dip' | 'client-css';
    x: number;
    y: number;
  } | null) => void;
  getViewRevision?: () => number;
  selectCharacter?: (id: string) => void;
  getPreferredDemoCharacter?: () => string;
  isDesktopPet?: boolean;
};

export function mountVoiceLab(
  engine: AgentDriverEngine, getPetPreviewUrl?: () => string, hostHooks?: VoiceLabHostHooks,
): () => void;
