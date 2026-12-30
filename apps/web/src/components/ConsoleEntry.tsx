import type { ReactNode } from 'react';
import { useDocumentAppearance } from '../lib/appearance-preferences';
import { AnimaWordmark } from './AnimaWordmark';

/** Entry screens have their own scroll area and no owner navigation. */
export function ConsoleEntry({
  title,
  children,
  reading = false,
  checking = false,
}: {
  title: string;
  children: ReactNode;
  reading?: boolean;
  checking?: boolean;
}) {
  useDocumentAppearance();
  return (
    <main className="app-viewport safe-app-frame console-entry">
      <div className={reading ? 'shared-conversation' : 'console-access'}>
        <header>
          {!checking && <AnimaWordmark />}
          <h1>{title}</h1>
        </header>
        {children}
      </div>
    </main>
  );
}
