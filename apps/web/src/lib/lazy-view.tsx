import { useEffect, useState, type ComponentType, type ReactNode } from 'react';

function UnavailableView() {
  return (
    <p role="alert">This view could not load. Reload Anima to try again.</p>
  );
}

// Keep route and selection changes synchronous. Only the view waits for its code.
export function lazyView<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  fallback: ReactNode = <p role="status">Loading settings…</p>,
) {
  let pending: Promise<ComponentType<Props>> | undefined;
  let loaded: ComponentType<Props> | undefined;
  return function LazyView(props: Props) {
    const [View, setView] = useState(() => loaded);
    useEffect(() => {
      if (View) return;
      let mounted = true;
      pending ??= load().catch(() => UnavailableView);
      void pending.then((component) => {
        loaded = component;
        if (mounted) setView(() => component);
      });
      return () => {
        mounted = false;
      };
    }, [View]);
    return View ? <View {...props} /> : fallback;
  };
}
