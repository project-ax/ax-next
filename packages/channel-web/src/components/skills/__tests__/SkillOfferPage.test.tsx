/** The page the link in Slack leads to: one offer, for its person. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { refreshSkillOffers, resetSkillOffers } from '@/lib/skill-offers';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import { SkillOfferPage } from '../SkillOfferPage';
import { offer, skillsServer, type StoredOffer } from './skills-server';

let warn: MockInstance;
beforeEach(() => {
  resetSkillOffers();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  vi.unstubAllGlobals();
});

function open(offers: StoredOffer[], id = offer().offerId) {
  const server = skillsServer([], { offers });
  const onNavigate = vi.fn<(route: WorkspaceRoute, opts?: { replace?: boolean }) => void>();
  render(<SkillOfferPage offerId={id} agents={[{ id: 'juniper', name: 'Juniper' }]} onNavigate={onNavigate} />);
  return { server, onNavigate };
}
const title = (name: string) => screen.findByRole('heading', { level: 1, name });
const NOT_FOUND = 'We couldn’t find this skill. It may have been answered already.';

describe('an offer’s page', () => {
  it('waits for the list, then shows the card and the way back', async () => {
    const { onNavigate } = open([offer()]);
    expect(screen.getByRole('status')).toHaveTextContent('Loading skill');
    await act(refreshSkillOffers);
    await title('New skill');
    expect(screen.getByText('Save “Compare quotes” as a skill?')).toBeInTheDocument();
    expect(screen.getByText('Juniper')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Back to Today' }));
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'today' });
  });

  it('says when it is a change', async () => {
    open([offer({ replaces: 'notes', replacesTitle: 'Meeting notes' })]);
    await act(refreshSkillOffers);
    await title('Change to a skill');
  });

  // The server answers the same for one that is somebody else's, was answered, or never was.
  it('says the same to everyone it isn’t for', async () => {
    open([]);
    await act(refreshSkillOffers);
    await title('Skill');
    expect(screen.getByText(NOT_FOUND)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Today' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says so when the list can’t be read, and tries again', async () => {
    const { server } = open([offer()]);
    server.intercept = () => new Response(null, { status: 500 });
    await act(refreshSkillOffers);
    expect(screen.getByText('We couldn’t load this skill just now. Nothing was lost.')).toBeInTheDocument();
    server.intercept = null;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await title('New skill');
  });

  it('goes to Today once it’s turned down, and never says it is lost', async () => {
    const { onNavigate } = open([offer()]);
    await act(refreshSkillOffers);
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ kind: 'today' }, { replace: true }));
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(screen.queryByText(NOT_FOUND)).toBeNull();
  });

  it('stays to say it was saved', async () => {
    const { onNavigate } = open([offer()]);
    await act(refreshSkillOffers);
    fireEvent.click(screen.getByRole('button', { name: 'Save as a skill' }));
    await screen.findByRole('link', { name: 'Saved. All your agents know it.' });
    await act(refreshSkillOffers);
    expect(screen.getByRole('link', { name: 'Saved. All your agents know it.' })).toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalled();
  });
});
