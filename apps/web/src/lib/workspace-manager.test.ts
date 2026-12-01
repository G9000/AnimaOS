import { describe, expect, it } from 'vitest';
import { workspaceManagerProfile } from './workspace-manager';

const context = {
  name: 'Anima',
  companyName: 'Studio',
  mission: 'Create useful content',
  initiative: 'balanced' as const,
  communication: 'concise' as const,
  priorities: '',
  agencyBrief: '',
};

describe('workspaceManagerProfile', () => {
  it('provides an overridable conversation default alongside owner choices', () => {
    for (const initiative of ['guided', 'balanced', 'proactive'] as const) {
      const profile = workspaceManagerProfile({
        ...context,
        initiative,
        priorities: 'Be formal, avoid humor, and ask fewer questions.',
      });
      expect(profile.system).toContain('## Default conversation behavior');
      expect(profile.system).toContain('configured identity, personality, communication style');
      expect(profile.system).toContain('Initiative: ' + initiative);
      expect(profile.system).toContain('Be formal, avoid humor, and ask fewer questions.');
      expect(profile.system.indexOf('## Default conversation behavior')).toBeLessThan(
        profile.system.indexOf('Owner’s workspace preferences:'),
      );
    }
  });

  it('provides a complete manager profile without a model call', () => {
    const profile = workspaceManagerProfile(context);
    expect(profile.bio).toContain('workspace manager');
    expect(profile.system).toContain('You are Anima');
    expect(profile.system).toContain('Studio');
    expect(profile.system).toContain('Create useful content');
    expect(profile.system).toContain('workspace manager');
    expect(profile.system).toContain('tool permissions');
  });

  it('uses initiative to decide when to arrange a bounded follow-up', () => {
    const guided = workspaceManagerProfile({
      ...context,
      initiative: 'guided',
    });
    const proactive = workspaceManagerProfile({
      ...context,
      initiative: 'proactive',
    });
    expect(guided.system).toContain('Ask before changing workspace files');
    expect(proactive.system).toContain('During active work');
    expect(guided.system).toContain('Ask before scheduling a follow-up');
    expect(workspaceManagerProfile(context).system).toContain('known time');
    expect(proactive.system).toContain('one read-only follow-up');
    expect(proactive.system).toContain('only when the owner asks for monitoring');
    expect(proactive.system).toContain('tool permissions');
  });

  it('retains the manager role alongside agency context and owner preferences', () => {
    const profile = workspaceManagerProfile({
      ...context,
      communication: 'detailed',
      priorities: 'Use British English',
      agencyBrief: '# Content calendar\nPlan the week',
    });
    expect(profile.system).toContain('workspace manager');
    expect(profile.system).toContain('# Content calendar');
    expect(profile.system).toContain('Use British English');
    expect(profile.style).toContain('context');
  });
});
