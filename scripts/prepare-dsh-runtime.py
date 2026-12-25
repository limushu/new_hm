"""Build the offline Windows SDK archive from the locked official npm distributions."""
import argparse
from hashlib import sha256
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

root = Path(__file__).resolve().parents[1]
src = root / 'desktop/dsh'
dist = root / 'src-tauri/dsh-runtime'
dist.mkdir(parents=True, exist_ok=True)


def build(deps):
    subprocess.run(['node', 'scripts/build-im-panel.mjs'], cwd=root, check=True)
    if (deps / 'package-lock.json').read_bytes() != (src / 'package-lock.json').read_bytes():
        raise ValueError('DSH lockfile mismatch')
    modules = deps / 'node_modules'
    for entry in ['node-win-x64/bin/node.exe', 'pnpm/bin/pnpm.mjs', '@deepseek-ai/dsh/lib/bin.js',
                  '@deepseek-ai/dsh-sdk-client/lib/index.js', '@koromix/koffi-win32-x64/win32_x64/koffi.node']:
        if not (modules / entry).is_file():
            raise FileNotFoundError(entry)
    out = dist / 'sdk.zip'
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=2) as archive:
        # Stable metadata lets upgrades reuse an unchanged runtime even across CI jobs.
        def add(file, name):
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.create_system = 0
            entry.external_attr = 0x20
            archive.writestr(entry, file.read_bytes(), compresslevel=2)

        for entry in ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'package.json', 'package-lock.json']:
            add(src / entry, entry)
        for base, dirs, files in os.walk(modules):
            if '.bin' in dirs:
                dirs.remove('.bin')
            dirs.sort()
            for name in sorted(files):
                file = Path(base) / name
                add(file, file.relative_to(deps).as_posix())
    digest = sha256(out.read_bytes()).hexdigest()
    (dist / 'sdk.sha256').write_text(digest, encoding='ascii')
    print('DSH SDK archive', out.stat().st_size, digest)


parser = argparse.ArgumentParser()
parser.add_argument('--installed', type=Path, help='Reuse the isolated developer npm install')
args = parser.parse_args()
if args.installed:
    build(args.installed)
else:
    with tempfile.TemporaryDirectory(prefix='anjian-sdk-') as tmp:
        for name in ['package.json', 'package-lock.json']:
            shutil.copy(src / name, tmp)
        subprocess.run([shutil.which('npm.cmd'), 'ci', '--ignore-scripts', '--no-audit',
                        '--no-fund', '--include=optional'], cwd=tmp, check=True)
        build(Path(tmp))
