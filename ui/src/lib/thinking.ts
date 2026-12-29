import type { ProviderDto, ThinkingProfileDto } from './api';

type Config = Pick<ProviderDto, 'providerType' | 'modelId' | 'thinkingProfile' | 'thinkingLevel'>;

export function profileFor(config: Config, profiles: ThinkingProfileDto[]) {
  const explicit = profiles.find(p => p.code === config.thinkingProfile?.trim());
  if (explicit) return explicit;
  const key = [config.providerType, config.modelId].map(s => s.trim().toLowerCase()).join(' ');
  return profiles.find(p => p.patterns?.length && p.patterns.every(pattern => new RegExp(pattern).test(key)));
}

export function effortFor(profile: ThinkingProfileDto | undefined, ...values: (string | null | undefined)[]) {
  if (!profile) return undefined;
  for (const value of [...values, profile.defaultLevel]) {
    const level = value?.trim().toLowerCase();
    if (level && profile.levels.includes(level)) return level;
  }
  return profile.levels[0];
}

export function effortLabel(level: string) {
  return level === 'xhigh' ? 'Extra High' : level.charAt(0).toUpperCase() + level.slice(1);
}

export function modelKey(p: ProviderDto) {
  return JSON.stringify([p.id, p.modelId, p.thinkingProfile, p.thinkingLevel]);
}
