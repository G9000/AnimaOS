import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { SessionSummary } from '@animaos/sdk';

export interface HeaderContextState {
  day: string | null;
  summary: SessionSummary | null;
  summaryInline: boolean;
  optionsSlot: HTMLElement | null;
}

interface Publisher {
  setDay: (day: string | null) => void;
  setSummary: (summary: SessionSummary | null) => void;
  setSummaryInline: (inline: boolean) => void;
  setOptionsSlot: (slot: HTMLElement | null) => void;
}

const StateContext = createContext<HeaderContextState | null>(null);
const PublisherContext = createContext<Publisher | null>(null);

export function HeaderContextProvider({ children }: { children: ReactNode }) {
  const [day, setDay] = useState<string | null>(null);
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  const [summaryInline, setSummaryInline] = useState(false);
  const [optionsSlot, setOptionsSlot] = useState<HTMLElement | null>(null);
  const state = useMemo(
    () => ({ day, summary, summaryInline, optionsSlot }),
    [day, summary, summaryInline, optionsSlot],
  );
  // Why: stable setters mean publishing never renders the publisher again.
  const publisher = useMemo(
    () => ({ setDay, setSummary, setSummaryInline, setOptionsSlot }),
    [],
  );
  return (
    <PublisherContext.Provider value={publisher}>
      <StateContext.Provider value={state}>{children}</StateContext.Provider>
    </PublisherContext.Provider>
  );
}

export function useHeaderContextState(): HeaderContextState | null {
  return useContext(StateContext);
}

export function HeaderOptionsSlot() {
  const publisher = useContext(PublisherContext);
  return <div className="chat-options-slot" ref={publisher?.setOptionsSlot} />;
}

export function usePublishHeaderDay(day: string | null): void {
  const publisher = useContext(PublisherContext);
  useEffect(() => {
    if (!publisher) return;
    publisher.setDay(day);
    return () => publisher.setDay(null);
  }, [publisher, day]);
}

export function usePublishHeaderSummary(
  summary: SessionSummary | null,
  inline = false,
): boolean {
  const publisher = useContext(PublisherContext);
  useEffect(() => {
    if (!publisher) return;
    publisher.setSummary(summary);
    publisher.setSummaryInline(inline);
    return () => {
      publisher.setSummary(null);
      publisher.setSummaryInline(false);
    };
  }, [publisher, summary, inline]);
  return publisher !== null;
}
