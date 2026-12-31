// Software bill of materials (CycloneDX 1.5, JSON) for one release. Pure: it takes the package.json, the package-lock.json and the versions that Electron reports,
// and returns the document. tools/release.mjs writes it next to the installers and signs it together with them (it is listed in SHA256SUMS).
import { randomUUID } from 'node:crypto';

const purl = (name, version) => `pkg:npm/${name.startsWith('@') ? '%40' + name.slice(1) : name}@${version}`;

/** runtime: { electron, chrome, node, v8 } (strings, may be missing). lock: parsed package-lock.json. */
export function buildSbom({ pkg, lock, runtime = {}, now = Date.now(), serial = null }) {
  const comps = [];
  const rt = (name, version, description, extra = {}) => { if (version) comps.push({ type: 'framework', 'bom-ref': `${name}@${version}`, name, version, description, scope: 'required', ...extra }); };
  rt('electron', runtime.electron, 'Application shell. Ships inside every installer, together with Chromium and Node.js.', { purl: purl('electron', runtime.electron ?? ''), licenses: [{ license: { id: 'MIT' } }] });
  rt('chromium', runtime.chrome, 'Browser engine inside Electron. Draws the window.', { purl: `pkg:generic/chromium@${runtime.chrome}`, licenses: [{ license: { name: 'BSD-3-Clause and others (see LICENSES.chromium.html in the install folder)' } }] });
  rt('nodejs', runtime.node, 'JavaScript runtime inside Electron. Runs the program code.', { purl: `pkg:generic/nodejs@${runtime.node}`, licenses: [{ license: { name: 'MIT and others' } }] });
  rt('v8', runtime.v8, 'JavaScript engine inside Electron.', { purl: `pkg:generic/v8@${runtime.v8}`, licenses: [{ license: { id: 'BSD-3-Clause' } }] });
  const direct = Object.keys(pkg.dependencies ?? {});
  // everything npm installs for BUILDING (electron-builder and its tools): listed, but marked as not shipped
  const seen = new Set(comps.map((c) => c.name + '@' + c.version));
  for (const [path, p] of Object.entries(lock?.packages ?? {})) {
    if (!path.startsWith('node_modules/') || !p.version) continue;
    const name = path.split('node_modules/').pop(); if (name === 'electron') continue;
    const key = name + '@' + p.version; if (seen.has(key)) continue; seen.add(key);
    const shipped = !p.dev && !p.optional; // the program has no runtime dependencies, so this is false for every package today
    comps.push({ type: 'library', 'bom-ref': key, name, version: p.version, scope: shipped ? 'required' : 'excluded', purl: purl(name, p.version), ...(p.license ? { licenses: [{ license: /^[\w.+-]+$/.test(String(p.license)) ? { id: String(p.license) } : { name: String(p.license) } }] } : {}) });
  }
  const app = { type: 'application', 'bom-ref': `${pkg.name}@${pkg.version}`, name: pkg.name, version: pkg.version, description: pkg.description ?? 'Adim Starting Point', supplier: { name: 'Adim' }, licenses: [{ license: { name: 'Proprietary (source available for inspection)' } }] };
  const electronRef = comps.find((c) => c.name === 'electron')?.['bom-ref'];
  return {
    bomFormat: 'CycloneDX', specVersion: '1.5', serialNumber: `urn:uuid:${serial ?? randomUUID()}`, version: 1,
    metadata: { timestamp: new Date(now).toISOString(), component: app, tools: { components: [{ type: 'application', name: 'asp-sbom', version: '1' }] }, manufacture: { name: 'Adim' },
      properties: [{ name: 'asp:runtime-dependencies', value: String(direct.length) }, { name: 'asp:note', value: 'Components with scope "excluded" are used only to build the installers and are not shipped.' }] },
    components: comps.sort((a, b) => (a.scope === b.scope ? (a.name < b.name ? -1 : 1) : a.scope === 'required' ? -1 : 1)),
    dependencies: [{ ref: app['bom-ref'], dependsOn: electronRef ? [electronRef, ...comps.filter((c) => ['chromium', 'nodejs', 'v8'].includes(c.name)).map((c) => c['bom-ref'])] : [] }],
  };
}
