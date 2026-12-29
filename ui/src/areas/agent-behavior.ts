import type { AnimationName } from '../lib/pixel-avatar';

export interface AgentBehaviorConfig {
    walkSpeed:   number; // tiles/ms, default 0.0025
    paceChance:  number; // weight for pace behavior
    restChance:  number; // weight for rest behavior
    thinkChance: number; // weight for thinking behavior
    standChance: number; // weight for standing still
    emoteChance: number; // weight for playing an autonomous emote (action animation)
    emoteAnims:  AnimationName[]; // emotes eligible for autonomous play
    emoteMs:     number; // autonomous emote duration, ms
}

export const DEFAULT_BEHAVIOR_CONFIG: AgentBehaviorConfig = {
    walkSpeed:   0.0025,
    paceChance:  0.38,
    restChance:  0.03,   // reduced — was 0.10, too frequent
    thinkChance: 0.25,
    standChance: 0.26,
    emoteChance: 0.08,   // occasional wave/talk/celebrate while idling
    emoteAnims:  ['wave', 'talk', 'celebrate'],
    emoteMs:     4000,
};
