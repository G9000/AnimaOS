import wordmark from '../../../../design/phosphor/brand/anima-wordmark.svg';

export function AnimaWordmark({
  className,
  alt = 'Anima',
}: {
  className?: string;
  alt?: string;
}) {
  return (
    <img
      src={wordmark}
      className={className ? `ph-wordmark ${className}` : 'ph-wordmark'}
      alt={alt}
      width={269}
      height={69}
      draggable={false}
    />
  );
}
