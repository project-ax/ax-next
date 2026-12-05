import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type MockInstance,
} from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrandingTab } from '../BrandingTab';
import * as brandingContext from '@/lib/branding-context';
import * as brandingClient from '@/lib/branding';
import { DEFAULT_BRANDING, type PutBrandingInput } from '@/lib/branding';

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
    const input = screen.getByLabelText('Light logo file');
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
    const input = screen.getByLabelText('Light logo file');
    // The picker's plumbing is not a tab stop: the labelled button is.
    expect(input).toHaveAttribute('tabindex', '-1');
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
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(putSpy.mock.calls[0]?.[0]).toMatchObject({ logoType: 'icon' });
  });

  it('rejects a disallowed file type and does not stage it', async () => {
    render(<BrandingTab />);
    const input = screen.getByLabelText('Light logo file');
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
    fireEvent.click(screen.getByRole('button', { name: /clear/i }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));
    expect(putSpy.mock.calls[0]?.[0]).toEqual({
      name: '',
      logoType: 'full',
      light: null,
      dark: null,
    });
  });
});

it('shows save and cancel only after editing and cancels without writing', () => {
  render(<BrandingTab />);
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Product name'), { target: { value: 'Draft name' } });
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByLabelText('Product name')).toHaveValue(DEFAULT_BRANDING.name);
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  expect(putSpy).not.toHaveBeenCalled();
});
