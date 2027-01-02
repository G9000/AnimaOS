import { useMemo } from 'react';
import type { Skill } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import {
  SLASH_COMMANDS,
  skillSlashCommands,
  type SlashCommand,
} from '../lib/slash-commands';
import { useRenderScope } from './useRenderScope';
import { useResourceData } from './useResource';

const NONE: readonly Skill[] = [];

const loadSkills = async (signal: AbortSignal): Promise<readonly Skill[]> => {
  const skills = await daemon.listSkills({ signal }).catch(() => NONE);
  return skills.length === 0 ? NONE : skills;
};

export function useSkillCommands({
  version,
  epoch,
  enabled,
}: {
  version: number;
  epoch: number;
  enabled: boolean;
}): readonly SlashCommand[] {
  const { data: skills } = useResourceData(enabled ? loadSkills : null, NONE, {
    version: useRenderScope(version, epoch),
  });
  return useMemo(
    () =>
      skills.length === 0
        ? SLASH_COMMANDS
        : [...SLASH_COMMANDS, ...skillSlashCommands(skills)],
    [skills],
  );
}
