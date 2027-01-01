import { useEffect, useMemo, useState } from 'react';
import type { Skill } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import {
  SLASH_COMMANDS,
  skillSlashCommands,
  type SlashCommand,
} from '../lib/slash-commands';

export function useSkillCommands({
  version,
  epoch,
  enabled,
}: {
  version: number;
  epoch: number;
  enabled: boolean;
}): readonly SlashCommand[] {
  const [skills, setSkills] = useState<readonly Skill[]>([]);
  useEffect(() => {
    const builtInsOnly = () =>
      setSkills((previous) => (previous.length ? [] : previous));
    if (!enabled) {
      builtInsOnly();
      return;
    }
    const controller = new AbortController();
    daemon.listSkills({ signal: controller.signal }).then(
      (next) => {
        if (controller.signal.aborted) return;
        setSkills((previous) =>
          previous.length === 0 && next.length === 0 ? previous : next,
        );
      },
      () => {
        if (!controller.signal.aborted) builtInsOnly();
      },
    );
    return () => controller.abort();
  }, [enabled, version, epoch]);
  return useMemo(
    () =>
      skills.length === 0
        ? SLASH_COMMANDS
        : [...SLASH_COMMANDS, ...skillSlashCommands(skills)],
    [skills],
  );
}
