// exeのアイコンとバージョン情報を書きかえる(Windowsがなくても動く)
import * as ResEdit from 'resedit';
import * as PELibrary from 'pe-library';
import fs from 'node:fs';
const [exe, ico, version, name] = process.argv.slice(2);
const pe = PELibrary.NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
const res = PELibrary.NtExecutableResource.from(pe);
const icon = ResEdit.Data.IconFile.from(fs.readFileSync(ico));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const gid = groups.length ? groups[0].id : 1, lang = groups.length ? groups[0].lang : 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, gid, lang, icon.icons.map(i => i.data));
const vis = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
for (const vi of vis) {
  const [a, b, c] = version.split('.').map(Number);
  vi.setFileVersion(a, b, c, 0, lang); vi.setProductVersion(a, b, c, 0, lang);
  for (const l of vi.getAllLanguagesForStringValues()) {
    vi.setStringValues(l, { FileDescription: name, ProductName: name, InternalName: name, OriginalFilename: name + '.exe', CompanyName: 'kengo Studio', LegalCopyright: 'kengo Studio', FileVersion: version, ProductVersion: version });
  }
  vi.outputToResourceEntries(res.entries);
}
res.outputResource(pe);
fs.writeFileSync(exe, Buffer.from(pe.generate()));
console.log('ok', exe);
