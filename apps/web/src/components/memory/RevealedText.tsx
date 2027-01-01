import { invisibleNote, revealInvisible } from '../../lib/skills';

// Why: the model wrote this text, so hidden
// characters are marked and it is never markup.
export function RevealedText({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const revealed = revealInvisible(text);
  return (
    <>
      <span className={className}>{revealed.text}</span>
      {revealed.count > 0 && (
        <small className="memory-hidden-note">
          {invisibleNote(revealed.count)}
        </small>
      )}
    </>
  );
}
