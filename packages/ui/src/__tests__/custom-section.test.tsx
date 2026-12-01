// @vitest-environment jsdom
import { StrictMode, useId, type ReactElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomSection, Text, defineComposite } from '../index.js';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const Demo = defineComposite({ name: 'Demo', purpose: 'Test demo', render: ({ label }: { label: string }) => <Text>{label}</Text> });
const NOT_COMPOSITE = 'CustomSection: wrap exactly one composite (defineComposite in src/composites/), not inline markup.';
const NO_REASON = 'CustomSection: reason is required — one sentence saying what the design system is missing here.';

function Plain() {
  return <span>plain</span>;
}

describe('defineComposite', () => {
  it('names the component and keeps its purpose', () => {
    expect(Demo.displayName).toBe('Demo');
    expect(Demo.composite).toEqual({ name: 'Demo', purpose: 'Test demo' });
  });

  it('hooks work in render', () => {
    const WithId = defineComposite({
      name: 'WithId',
      purpose: 'hook test',
      render: (_p: Record<never, never>) => {
        const id = useId();
        return <span id={id} />;
      },
    });
    const { container } = render(<WithId />);
    const span = container.querySelector('span');
    expect(span).not.toBeNull();
    expect(span?.id).toBeTruthy();
  });

  it('a composite that renders nothing leaves nothing', () => {
    const Empty = defineComposite({ name: 'Empty', purpose: 'nothing', render: (_p: Record<never, never>) => null });
    const { container } = render(
      <CustomSection reason="r">
        <Empty />
      </CustomSection>,
    );
    expect(container.firstChild).toBeNull();
  });
});

describe('CustomSection', () => {
  it('adds no element of its own', () => {
    const a = render(
      <CustomSection reason="r">
        <Demo label="x" />
      </CustomSection>,
    );
    const wrapped = a.container.innerHTML;
    a.unmount();
    const b = render(<Demo label="x" />);
    expect(wrapped).toBe(b.container.innerHTML);
  });

  it.each([
    ['a plain component', <Plain key="p" />],
    ['an intrinsic element', <div key="d" />],
    ['a fragment', <><Demo label="x" /></>],
  ])('reports %s once', (_n, child) => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<CustomSection reason="r">{child}</CustomSection>);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(NOT_COMPOSITE);
  });

  it('is quiet for a composite', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <CustomSection reason="r">
        <Demo label="x" />
      </CustomSection>,
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it('reports a blank reason once', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <CustomSection reason="  ">
        <Demo label="x" />
      </CustomSection>,
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(NO_REASON);
  });

  it('does not throw when a JS caller omits reason, and reports it as missing', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Loose = CustomSection as unknown as (props: { children: ReactElement }) => ReactElement;
    expect(() =>
      render(
        <Loose>
          <Demo label="x" />
        </Loose>,
      ),
    ).not.toThrow();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(NO_REASON);
  });

  it('reports once under StrictMode', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <StrictMode>
        <CustomSection reason="r">
          <div />
        </CustomSection>
      </StrictMode>,
    );
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('is silent in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <CustomSection reason=" ">
        <div />
      </CustomSection>,
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it('renders on the server like the bare composite, with no style attribute', () => {
    const html = renderToString(
      <CustomSection reason="r">
        <Demo label="x" />
      </CustomSection>,
    );
    expect(html).toBe(renderToString(<Demo label="x" />));
    expect(html).not.toContain('style=');
  });
});
