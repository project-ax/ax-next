import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type MockInstance,
} from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { toast } from '@project-ax/ui';
import { BrandingTab } from '../BrandingTab';
import * as brandingContext from '@/lib/branding-context';
import * as brandingClient from '@/lib/branding';
import { ALLOWED_LOGO_TYPES, DEFAULT_BRANDING, type PutBrandingInput } from '@/lib/branding';
import { fileInputFor } from '@/test-utils/file-input';

let putSpy: MockInstance<(input: PutBrandingInput) => Promise<void>>;

beforeEach(() => {
  vi.spyOn(brandingContext, 'useBranding').mockReturnValue({
    branding: DEFAULT_BRANDING,
    loaded: true,
    refresh: () => {},
  });
  putSpy = vi
    .spyOn(brandingClient, 'putBranding')
    .mockResolvedValue(undefined);
});

afterEach(() => vi.restoreAllMocks());

function pngFile(): File {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
  return new File([bytes], 'logo.png', { type: 'image/png' });
}

describe('BrandingTab', () => {
  it('saves the product name', async () => {
    render(<BrandingTab />);
    const nameInput = screen.getByLabelText(/product name/i);
    fireEvent.change(nameInput, { target: { value: 'Canopy AI' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(putSpy.mock.calls[0]?.[0]).toMatchObject({ name: 'Canopy AI' });
  });

  it('uploads a chosen light logo as base64', async () => {
    render(<BrandingTab />);
    const input = fileInputFor(screen.getByRole('button', { name: /^(Upload|Replace) light logo$/ }));
    fireEvent.change(input, { target: { files: [pngFile()] } });
    await waitFor(() => expect(screen.getByText(/logo\.png/i)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    const arg = putSpy.mock.calls[0]?.[0] as {
      light?: { contentType: string; dataBase64: string };
    };
    expect(arg.light?.contentType).toBe('image/png');
    expect(typeof arg.light?.dataBase64).toBe('string');
    expect((arg.light?.dataBase64.length ?? 0) > 0).toBe(true);
  });

  it('the light logo has one named Upload button that opens the hidden file picker', async () => {
    render(<BrandingTab />);
    const input = fileInputFor(screen.getByRole('button', { name: /^(Upload|Replace) light logo$/ }));
    // The picker's plumbing is not a tab stop, and no second control: the labelled button is the only one.
    expect(input).toHaveAttribute('tabindex', '-1');
    expect(input).toHaveAttribute('aria-hidden', 'true');
    expect(input).toHaveAttribute('accept', ALLOWED_LOGO_TYPES.join(','));
    const picked = vi.spyOn(input as HTMLInputElement, 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Upload light logo' }));
    expect(picked).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { files: [pngFile()] } });
    // Staged: the same button now replaces it, and Remove names the logo too.
    expect(await screen.findByRole('button', { name: 'Replace light logo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove light logo' })).toBeInTheDocument();
  });

  it('saves the chosen logo style', async () => {
    render(<BrandingTab />);
    const style = screen.getByLabelText('Logo style');
    fireEvent.change(style, { target: { value: 'icon' } });
    expect(style).toHaveDisplayValue('Icon and name');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(putSpy.mock.calls[0]?.[0]).toMatchObject({ logoType: 'icon' });
  });

  it('rejects a disallowed file type and does not stage it', async () => {
    render(<BrandingTab />);
    const input = fileInputFor(screen.getByRole('button', { name: /^(Upload|Replace) light logo$/ }));
    const pdf = new File([new Uint8Array([1, 2, 3])], 'bad.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(input, { target: { files: [pdf] } });
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('clears all branding back to defaults', async () => {
    render(<BrandingTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear branding' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Clear branding' }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(putSpy.mock.calls[0]?.[0]).toEqual({
      name: '',
      logoType: 'full',
      light: null,
      dark: null,
    });
  });
});

describe('BrandingTab preview', () => {
  async function stageLight(): Promise<void> {
    fireEvent.change(fileInputFor(screen.getByRole('button', { name: /^(Upload|Replace) light logo$/ })), { target: { files: [pngFile()] } });
    await screen.findByRole('button', { name: 'Replace light logo' });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  }

  it('shows the chosen picture on both tiles, inverting only the dark one when there is no dark logo', async () => {
    render(<BrandingTab />);
    await stageLight();
    const [lightTile, darkTile] = screen.getAllByRole('img', { name: 'ax' });
    expect(lightTile?.getAttribute('src')).toMatch(/^data:image\/png/);
    expect(darkTile?.getAttribute('src')).toBe(lightTile?.getAttribute('src'));
    expect(lightTile).not.toHaveClass('ax-invert');
    expect(darkTile).toHaveClass('ax-invert');
    expect(darkTile?.hasAttribute('style')).toBe(false);
  });

  it('does not invert the dark tile once a dark logo is chosen', async () => {
    render(<BrandingTab />);
    await stageLight();
    fireEvent.click(screen.getByRole('button', { name: /^Dark logo/ }));
    fireEvent.change(fileInputFor(screen.getByRole('button', { name: /^(Upload|Replace) dark logo$/ })), { target: { files: [pngFile()] } });
    await screen.findByRole('button', { name: 'Replace dark logo' });
    const [lightTile, darkTile] = screen.getAllByRole('img', { name: 'ax' });
    expect(lightTile).not.toHaveClass('ax-invert');
    expect(darkTile).not.toHaveClass('ax-invert');
  });

  it('keeps the icon preview decorative, with the name beside it', async () => {
    render(<BrandingTab />);
    fireEvent.change(screen.getByLabelText('Logo style'), { target: { value: 'icon' } });
    await stageLight();
    expect(screen.queryByRole('img')).toBeNull();
    const imgs = document.querySelectorAll('img');
    expect(imgs).toHaveLength(2);
    for (const img of imgs) expect(img).toHaveAttribute('aria-hidden', 'true');
    expect(imgs[1]).toHaveClass('ax-invert');
    expect(imgs[0]).not.toHaveClass('ax-invert');
  });
});

it('no save bar until something changes; Discard puts the saved name and style back and drops chosen logos', async () => {
  render(<BrandingTab />);
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Product name'), { target: { value: 'Draft name' } });
  fireEvent.change(screen.getByLabelText('Logo style'), { target: { value: 'icon' } });
  fireEvent.change(fileInputFor(screen.getByRole('button', { name: /^(Upload|Replace) light logo$/ })), { target: { files: [pngFile()] } });
  await screen.findByRole('button', { name: 'Replace light logo' });
  expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(screen.getByLabelText('Product name')).toHaveValue(DEFAULT_BRANDING.name);
  expect(screen.getByLabelText('Logo style')).toHaveDisplayValue('Full logo');
  expect(screen.getByRole('button', { name: 'Upload light logo' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  expect(putSpy).not.toHaveBeenCalled();
});

function lastToast(spy: MockInstance): { title: string; description?: string } {
  return spy.mock.calls[spy.mock.calls.length - 1]?.[0] as { title: string; description?: string };
}

describe('BrandingTab saving', () => {
  it('Save toasts "Branding saved" / "Your branding is live.", and the bar stays gone while the branding re-reads', async () => {
    const show = vi.spyOn(toast, 'show').mockReturnValue(undefined as never);
    vi.spyOn(brandingContext, 'useBranding').mockReturnValue({
      branding: DEFAULT_BRANDING,
      loaded: true,
      refresh: () => new Promise<void>(() => {}) as never,
    });
    render(<BrandingTab />);
    fireEvent.change(screen.getByLabelText('Product name'), { target: { value: 'Canopy AI' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    expect(lastToast(show)).toMatchObject({ title: 'Branding saved', description: 'Your branding is live.' });
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.getByLabelText('Product name')).toHaveValue('Canopy AI');
  });

  it('a failed save keeps the bar and shows the error', async () => {
    putSpy.mockRejectedValueOnce(new Error('Logo too large'));
    render(<BrandingTab />);
    fireEvent.change(screen.getByLabelText('Product name'), { target: { value: 'Canopy AI' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Logo too large')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
  });


  const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

  function deferPut(): () => void {
    let release: () => void = () => {};
    putSpy.mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
    return () => release();
  }

  it('after a save lands, focus returns to the Product name field it came from', async () => {
    render(<BrandingTab />);
    const nameInput = screen.getByLabelText('Product name');
    fireEvent.change(nameInput, { target: { value: 'Canopy AI' } });
    const release = deferPut();
    act(() => nameInput.focus());
    const save = screen.getByRole('button', { name: 'Save' });
    act(() => save.focus());
    fireEvent.click(save);
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    release();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
    await settle();
    expect(document.activeElement).toBe(nameInput);
  });

  it('after a save lands, focus returns to the logo picker button it came from, though its label changed', async () => {
    render(<BrandingTab />);
    fireEvent.change(fileInputFor(screen.getByRole('button', { name: /^(Upload|Replace) light logo$/ })), { target: { files: [pngFile()] } });
    const picker = await screen.findByRole('button', { name: 'Replace light logo' });
    const release = deferPut();
    act(() => picker.focus());
    const save = screen.getByRole('button', { name: 'Save' });
    act(() => save.focus());
    fireEvent.click(save);
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    release();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
    await settle();
    const after = screen.getByRole('button', { name: 'Upload light logo' });
    expect(after).toBe(picker);
    expect(document.activeElement).toBe(picker);
  });

  it('Discard after a failed save clears the error and puts the saved values back', async () => {
    putSpy.mockRejectedValueOnce(new Error('Logo too large'));
    render(<BrandingTab />);
    fireEvent.change(screen.getByLabelText('Product name'), { target: { value: 'Canopy AI' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Logo too large')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByText('Logo too large')).toBeNull();
    expect(screen.getByLabelText('Product name')).toHaveValue(DEFAULT_BRANDING.name);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  async function openClearDialog() {
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear branding' }));
    return screen.findByRole('dialog');
  }

  it('Clear branding asks "Clear branding?" first; Cancel changes nothing', async () => {
    render(<BrandingTab />);
    const dialog = await openClearDialog();
    expect(within(dialog).getByText('Clear branding?')).toBeInTheDocument();
    expect(
      within(dialog).getByText('This puts back the default name and logo for everyone and removes the logos you uploaded.'),
    ).toBeInTheDocument();
    expect(putSpy).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('confirming the clear saves the defaults once, toasts "Branding cleared" / "The default name and logo are back.", and the fields show the defaults', async () => {
    const show = vi.spyOn(toast, 'show').mockReturnValue(undefined as never);
    render(<BrandingTab />);
    fireEvent.change(screen.getByLabelText('Product name'), { target: { value: 'Canopy AI' } });
    fireEvent.change(screen.getByLabelText('Logo style'), { target: { value: 'icon' } });
    const dialog = await openClearDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear branding' }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(putSpy.mock.calls[0]?.[0]).toEqual({ name: '', logoType: 'full', light: null, dark: null });
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    expect(lastToast(show)).toMatchObject({ title: 'Branding cleared', description: 'The default name and logo are back.' });
    expect(screen.getByLabelText('Product name')).toHaveValue('');
    expect(screen.getByLabelText('Logo style')).toHaveDisplayValue('Full logo');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a failed clear shows the error in the dialog, which stays open', async () => {
    putSpy.mockRejectedValueOnce(new Error('Server said no'));
    render(<BrandingTab />);
    const dialog = await openClearDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear branding' }));
    expect(await within(await screen.findByRole('dialog')).findByText('Server said no')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('Clear branding is off while a save is out', async () => {
    let release: () => void = () => {};
    putSpy.mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
    render(<BrandingTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.change(screen.getByLabelText('Product name'), { target: { value: 'Canopy AI' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Clear branding' })).toBeDisabled());
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Clear branding' })).toBeEnabled());
  });
});
