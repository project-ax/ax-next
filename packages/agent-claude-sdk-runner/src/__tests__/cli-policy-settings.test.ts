import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildPolicySettings, pinRemoteSettings } from '../cli-policy-settings.js';

let cfg: string;
beforeEach(async () => {
  cfg = await fs.mkdtemp(path.join(os.tmpdir(), 'ax-policy-settings-'));
});
afterEach(async () => {
  await fs.rm(cfg, { recursive: true, force: true });
});

describe('buildPolicySettings', () => {
  it("turns off commands in a skill's text, and hooks that aren't ours", () => {
    expect(buildPolicySettings()).toEqual({
      disableSkillShellExecution: true,
      strictPluginOnlyCustomization: ['hooks'],
    });
  });
});

describe('pinRemoteSettings', () => {
  it("leaves an empty cache where the CLI looks for its organization's settings", async () => {
    await pinRemoteSettings(cfg);
    expect(await fs.readdir(cfg)).toEqual(['remote-settings.json']);
    expect(JSON.parse(await fs.readFile(path.join(cfg, 'remote-settings.json'), 'utf8'))).toEqual({});
  });

  it('fails when it cannot write it', async () => {
    await expect(pinRemoteSettings(path.join(cfg, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
