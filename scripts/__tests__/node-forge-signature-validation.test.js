import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

// Keep the CVE-2026-85393 regression after replacing our local backport with
// node-forge 1.4.1 (now 1.5.0: 1.4.3 also fixed GHSA-w4xr-hqv8-ch44,
// GHSA-6cv4-p8m7-4r25 and GHSA-j8rw-jp99-435v, 1.4.4 fixes GHSA-w73w-hhm4-q25p,
// multi-prime keys read as two-prime, and 1.5.0 fixes GHSA-q5xr-2c22-5qfr,
// GHSA-v27q-xm59-5w47, GHSA-9qhm-wq3j-j774 and GHSA-j9p8-jr9h-jf4f). Test both consumers,
// including the preset's test tools, in the unconditional scripts suite so a
// dependency regression fails CI.
for (const consumer of ['packages/credential-proxy', 'presets/k8s']) {
  describe(`${consumer}: node-forge PKCS#1 signature validation`, () => {
    const require = createRequire(new URL(`../../${consumer}/package.json`, import.meta.url));
    const forge = require('node-forge');
    let keys;
    let digest;

    beforeAll(() => {
      keys = forge.pki.rsa.generateKeyPair({ bits: 1024 });
      const md = forge.md.sha256.create();
      md.update('AX signature validation regression');
      digest = md.digest().getBytes();
    });

    function signature({ parameters, extraChildren }) {
      const { asn1 } = forge;
      const child = (type, value) => asn1.create(asn1.Class.UNIVERSAL, type, false, value);
      const algorithm = [child(asn1.Type.OID, asn1.oidToDer(forge.pki.oids.sha256).getBytes())];
      if (parameters) algorithm.push(child(asn1.Type.NULL, ''));
      for (let i = 0; i < extraChildren; i++) {
        algorithm.push(child(asn1.Type.OCTETSTRING, 'unconsumed signature garbage'));
      }
      const info = asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
        asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, algorithm),
        child(asn1.Type.OCTETSTRING, digest),
      ]);
      // Sign the malformed DigestInfo with valid PKCS#1 padding, isolating the
      // nested ASN.1 check from key strength and padding validation.
      return keys.privateKey.sign(asn1.toDer(info).getBytes(), 'NONE');
    }

    it.each([true, false])('accepts a valid DigestAlgorithm (NULL parameters: %s)', (parameters) => {
      expect(keys.publicKey.verify(digest, signature({ parameters, extraChildren: 0 }))).toBe(true);
    });

    it.each([true, false])('rejects an extra nested DigestAlgorithm child (NULL parameters: %s)', (parameters) => {
      expect(() => keys.publicKey.verify(digest, signature({ parameters, extraChildren: 1 })))
        .toThrow('DigestInfo');
    });

    // GHSA-w73w-hhm4-q25p: <= 1.4.3 read a multi-prime RSAPrivateKey (RFC 8017 A.1.2:
    // version 1 plus otherPrimeInfos) as a two-prime key, so its signatures were wrong
    // in a way that reveals factors of the modulus. 1.4.4 refuses such a key.
    it('reads a two-prime RSAPrivateKey and refuses a multi-prime one', () => {
      const { asn1, pki } = forge;
      const twoPrime = pki.privateKeyToAsn1(keys.privateKey);
      expect(pki.privateKeyFromAsn1(twoPrime).n.equals(keys.privateKey.n)).toBe(true);

      const multiPrime = pki.privateKeyToAsn1(keys.privateKey);
      const int = (hex) => asn1.create(asn1.Class.UNIVERSAL, asn1.Type.INTEGER, false, forge.util.hexToBytes(hex));
      multiPrime.value[0] = int('01');
      multiPrime.value.push(asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
        asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [int('07'), int('03'), int('05')]),
      ]));
      expect(() => pki.privateKeyFromAsn1(multiPrime)).toThrow('Only two-prime RSAPrivateKey version 0 is supported.');
    });

    // A certificate for `name`, read back from its PEM form.
    function certificateFor(name, { issuer = name, extensions = [] } = {}) {
      const { pki, md } = forge;
      const cert = pki.createCertificate();
      cert.publicKey = keys.publicKey;
      cert.validity.notAfter = new Date(Date.now() + 86_400_000);
      cert.setSubject([{ name: 'commonName', value: name }]);
      cert.setIssuer([{ name: 'commonName', value: issuer }]);
      cert.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 2, value: name }] }, ...extensions]);
      cert.sign(keys.privateKey, md.sha256.create());
      return pki.certificateFromPem(pki.certificateToPem(cert));
    }

    // GHSA-q5xr-2c22-5qfr: <= 1.4.5 decoded a misplaced "=" to a character that is
    // not a byte, so a changed certificate could keep a valid signature.
    it('refuses base64 with a misplaced "="', () => {
      expect(forge.util.decode64('YWI=')).toBe('ab');
      expect(() => forge.util.decode64('=WJj')).toThrow('misplaced "="');
    });

    // GHSA-v27q-xm59-5w47: <= 1.4.5 kept only the low byte of a character above
    // 0xFF, so a certificate for "adm\u0169n" was issued for "admin".
    it('never issues a certificate for another name than the one asked for', () => {
      expect('\u0169'.charCodeAt(0) & 0xff).toBe('i'.charCodeAt(0));
      const cert = certificateFor('adm\u0169n.example.com');
      expect(cert.subject.getField('CN').value).not.toBe('admin.example.com');
      expect(cert.getExtension('subjectAltName').altNames[0].value).not.toBe('admin.example.com');
    });

    // GHSA-j9p8-jr9h-jf4f: < 1.5.0 accepted a certificate issued by one that is in
    // the store but is not a CA, when the chain left the issuer out.
    it('refuses a certificate whose issuer in the store is not a CA', () => {
      const { pki } = forge;
      const verify = (cA) => {
        const issuer = certificateFor('issuer.example.com', { extensions: [{ name: 'basicConstraints', cA }] });
        const leaf = certificateFor('leaf.example.com', { issuer: 'issuer.example.com' });
        return pki.verifyCertificateChain(pki.createCaStore([issuer]), [leaf]);
      };
      expect(verify(true)).toBe(true);
      expect(() => verify(false)).toThrow(expect.objectContaining({ message: 'Certificate issuer in the CA store is not a CA.' }));
    });
  });
}

it('uses the pinned upstream node-forge fix without a local patch or audit exception', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const manifest = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'));
  const proxy = JSON.parse(readFileSync(`${root}/packages/credential-proxy/package.json`, 'utf8'));
  const preset = JSON.parse(readFileSync(`${root}/presets/k8s/package.json`, 'utf8'));
  expect(proxy.dependencies['node-forge']).toBe('1.5.0');
  expect(preset.devDependencies['node-forge']).toBe('1.5.0');
  expect(manifest.pnpm.patchedDependencies).not.toHaveProperty('node-forge@1.4.0');
  // The braces exception (GHSA-vfj7-8cjw-p6xm, TASK-750) has its own guard in
  // braces-dev-only-audit-exception.test.js. The zod one (GHSA-mrhx-c7xc-m3w5) is
  // covered by a local patch, patches/zod@3.25.76.patch (TASK-938), guarded by
  // zod-issue-bound.test.js and zod-audit-exception.test.js. The minimatch
  // (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4, GHSA-p9q2-3w37-w9wr,
  // GHSA-69rp-mmxg-f33g, GHSA-x3pc-7mcg-p4r2) and glob
  // (GHSA-3g3m-2fjr-6pw4, GHSA-c6wh-w8c3-cv3g, GHSA-ph72-6qx5-m2gq) exceptions are
  // guarded by minimatch-glob-dev-only-audit-exception.test.js,
  // and the picomatch one (GHSA-fc5q-39xc-vjpf) by
  // picomatch-audit-exception.test.js, the parse5 one (GHSA-wp8c-jm64-5g84) by
  // parse5-audit-exception.test.js, and the better-auth one (GHSA-q747-mqgr-4gh7) by
  // better-auth-phone-audit-exception.test.js. Any further entry needs a guard too.
  expect(manifest.pnpm.auditConfig).toEqual({
    ignoreGhsas: ['GHSA-vfj7-8cjw-p6xm', 'GHSA-mrhx-c7xc-m3w5', 'GHSA-g3hv-75wg-m249', 'GHSA-3g3m-2fjr-6pw4', 'GHSA-fc5q-39xc-vjpf',
      'GHSA-c859-jr93-m5j4', 'GHSA-c6wh-w8c3-cv3g', 'GHSA-wp8c-jm64-5g84',
      'GHSA-q747-mqgr-4gh7', 'GHSA-ph72-6qx5-m2gq', 'GHSA-p9q2-3w37-w9wr',
      'GHSA-69rp-mmxg-f33g', 'GHSA-x3pc-7mcg-p4r2'],
  });
});
