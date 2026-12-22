import type { ReactNode } from 'react';
import hello from '../../../../../design/phosphor/artwork/hello.png';
import iris from '../../../../../design/phosphor/artwork/iris.png';
import memory from '../../../../../design/phosphor/artwork/memory.png';
import modelDetail from '../../../../../design/phosphor/artwork/scene/model-detail.png';
import modelHalo from '../../../../../design/phosphor/artwork/scene/model-halo.png';
import workspaceDetail from '../../../../../design/phosphor/artwork/scene/workspace-detail.png';
import workspaceHalo from '../../../../../design/phosphor/artwork/scene/workspace-halo.png';
import voice from '../../../../../design/phosphor/artwork/voice.png';

export type SceneStep =
  'welcome' | 'existing' | 'model' | 'you' | 'access' | 'voice';

const artwork = { welcome: hello, you: iris, voice, memory };

export function OnboardingScene({
  step,
  modelLabel,
  sourceLabel,
  rootPath,
  children,
}: {
  step: SceneStep | 'memory';
  modelLabel: string;
  sourceLabel: string;
  rootPath: string;
  children?: ReactNode;
}) {
  const model = step === 'model';
  return (
    <div className="onboarding__scene" data-step={step}>
      {step === 'model' || step === 'existing' || step === 'access' ? (
        <div className="ob-art ob-plate" aria-hidden="true">
          <figure>
            <img src={model ? modelHalo : workspaceHalo} alt="" />
            <figcaption>{model ? 'MODEL' : 'WORKSPACE'}</figcaption>
          </figure>
          <img src={model ? modelDetail : workspaceDetail} alt="" />
        </div>
      ) : (
        <img className="ob-art" src={artwork[step]} alt="" draggable={false} />
      )}
      {model && modelLabel && (
        <div className="ob-caption" aria-hidden="true">
          <strong>
            {sourceLabel && sourceLabel + ' · '}
            {modelLabel}
          </strong>
        </div>
      )}
      {step === 'access' && (
        <div className="ob-caption" aria-hidden="true">
          <strong>Home folder</strong>
          {rootPath && <code>{rootPath.replace(/^\\\\\?\\/, '')}</code>}
        </div>
      )}
      {children}
    </div>
  );
}
