import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs';
import type { ReactNode } from 'react';

interface SectionTabsProps<T extends string> {
  label: string;
  items: readonly { id: T; label: ReactNode }[];
  value: T;
  onChange: (next: T) => void;
  activation?: 'manual' | 'automatic';
  actions?: ReactNode;
  children: ReactNode;
}

export function SectionTabs<T extends string>({
  label,
  items,
  value,
  onChange,
  actions,
  activation = 'manual',
  children,
}: SectionTabsProps<T>) {
  return (
    <Tabs
      className="section-tabs"
      value={value}
      activation={activation}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <div className="section-tabs-head">
        <TabsList className="section-tabs-list" aria-label={label}>
          {items.map((item) => (
            <TabsTab key={item.id} className="section-tab" value={item.id}>
              {item.label}
            </TabsTab>
          ))}
        </TabsList>
        {actions}
      </div>
      {items.map(({ id }) => (
        <TabsPanel
          key={id}
          value={id}
          className="section-tab-panel"
          keepMounted
        >
          {value === id && children}
        </TabsPanel>
      ))}
    </Tabs>
  );
}
