import {
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from 'react';

function UnavailableView() {
  return (
    <p role="alert">This view could not load. Reload Anima to try again.</p>
  );
}

export function lazyView<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  fallback: ReactNode = <p role="status">Loading settings…</p>,
) {
  let pending: Promise<ComponentType<Props>> | undefined;
  let loaded: ComponentType<Props> | undefined;
  const subscribe = (notify: () => void) => {
    let mounted = true;
    pending ??= load().catch(() => UnavailableView);
    void pending.then((component) => {
      loaded = component;
      if (mounted) notify();
    });
    return () => {
      mounted = false;
    };
  };
  const readView = () => loaded;
  return function LazyView(props: Props) {
    const View = useSyncExternalStore(subscribe, readView);
    return View ? <View {...props} /> : fallback;
  };
}
