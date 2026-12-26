import hello from '../../../../../design/phosphor/artwork/hello.png';
import modelDetail from '../../../../../design/phosphor/artwork/scene/model-detail.png';
import modelHalo from '../../../../../design/phosphor/artwork/scene/model-halo.png';
import workspaceDetail from '../../../../../design/phosphor/artwork/scene/workspace-detail.png';
import workspaceHalo from '../../../../../design/phosphor/artwork/scene/workspace-halo.png';

export type SceneStep = 'welcome' | 'existing' | 'folder' | 'model';

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
}

/** The square handles on the corners of a frame. */
function Corners() {
  return (
    <>
      <i />
      <i />
      <i />
      <i />
    </>
  );
}

/** Artwork beside the form. It only repeats choices made in the form, so
 *  assistive technology skips it. */
export function OnboardingScene({
  step,
  modelLabel,
  sourceLabel,
  sourceNote,
  rootPath,
}: {
  step: SceneStep;
  modelLabel: string;
  sourceLabel: string;
  sourceNote: string;
  rootPath: string;
}) {
  return (
    <div className="onboarding__scene" data-step={step} aria-hidden="true">
      {step === 'folder' ? (
        <div className="ob-art ob-plate">
          <div className="ob-frame ob-frame--accent">
            <p className="ob-tag">
              <b>HOME FOLDER</b> {folderName(rootPath)}
            </p>
            <img src={workspaceHalo} alt="" />
            <Corners />
          </div>
          <div className="ob-frame ob-frame--accent ob-frame--detail">
            <img src={workspaceDetail} alt="" />
            <Corners />
          </div>
        </div>
      ) : step === 'model' ? (
        <div className="ob-art ob-plate">
          <div className="ob-frame">
            <img src={modelHalo} alt="" />
          </div>
          <div className="ob-frame ob-frame--accent ob-frame--detail">
            <img src={modelDetail} alt="" />
            <Corners />
          </div>
          {modelLabel && (
            <div className="ob-thinks">
              <span>Thinks with</span>
              <strong>{modelLabel}</strong>
              <span>{sourceLabel}</span>
            </div>
          )}
          <p className="ob-caption">{sourceNote}</p>
        </div>
      ) : (
        <img className="ob-art" src={hello} alt="" draggable={false} />
      )}
      {step !== 'welcome' && (
        <img className="ob-emblem" src={workspaceHalo} alt="" />
      )}
    </div>
  );
}
