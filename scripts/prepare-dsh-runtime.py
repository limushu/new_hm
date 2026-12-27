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

# Before file-based identities, Windows stored the digest of the entire ZIP.
# The retained files from the signed 2.0.16 distribution were checked byte for
# byte. Never accept its archive marker for a different set of runtime files.
legacy_archives = {
    '141a2d2520d6f2a070869b7b635553ee9c8e63c5be3e85f864d55e0087ecb527':
        'ca5b0ba495061a4387f2f17abfe042fd3feb39498b86aff33b50390f92de9bea',
}


def runtime_file(name):
    # npm's private install cache varies across npm versions even with exactly
    # the same dependencies. Keep the actual, locked package-lock.json.
    if name == 'node_modules/.package-lock.json':
        return False
    # Only omit compiler outputs unused by Node. Keep sources, plugin assets,
    # templates and skill files, even if a package publishes no compiled JS.
    if not name.startswith('node_modules/') or '/skills/' in name or '/templates/' in name:
        return True
    return not name.endswith(('.js.map', '.mjs.map', '.cjs.map', '.d.ts.map',
                              '.d.mts.map', '.d.cts.map', '.d.ts', '.d.mts', '.d.cts'))


def digest(stream):
    stream.seek(0)
    result = sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
        result.update(chunk)
    return result.hexdigest()


def build(deps):
    dist.mkdir(parents=True, exist_ok=True)
    subprocess.run(['node', 'scripts/build-im-panel.mjs'], cwd=root, check=True)
    if (deps / 'package-lock.json').read_bytes() != (src / 'package-lock.json').read_bytes():
        raise ValueError('DSH lockfile mismatch')
    modules = deps / 'node_modules'
    for entry in ['node-win-x64/bin/node.exe', 'pnpm/bin/pnpm.mjs', '@deepseek-ai/dsh/lib/bin.js',
                  '@deepseek-ai/dsh-sdk-client/lib/index.js', '@koromix/koffi-win32-x64/win32_x64/koffi.node']:
        if not (modules / entry).is_file():
            raise FileNotFoundError(entry)
    with tempfile.TemporaryDirectory(dir=dist) as stage:
        package(deps, src, Path(stage))
        for name in ['sdk.zip', 'sdk.identity', 'sdk.sha256']:
            (Path(stage) / name).replace(dist / name)


def entries(deps, source):
    for name in ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'package.json', 'package-lock.json']:
        yield source / name, name
    for base, dirs, files in os.walk(deps / 'node_modules'):
        if '.bin' in dirs:
            dirs.remove('.bin')
        dirs.sort()
        for name in sorted(files):
            file = Path(base) / name
            yield file, file.relative_to(deps).as_posix()


def package(deps, source, output, compression=6):
    # Identity follows only the ordered paths and file contents. Changing
    # the compression level or zlib version must not reinstall an identical SDK.
    identity = sha256()
    out = output / 'sdk.zip'
    with out.open('w+b') as new:
        with zipfile.ZipFile(new, 'w') as archive:
            for path, name in entries(deps, source):
                if not runtime_file(name):
                    continue
                data = path.read_bytes()
                identity.update(name.encode('utf-8') + b'\0' + sha256(data).digest())
                entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                entry.compress_type = zipfile.ZIP_DEFLATED
                entry.create_system = 0
                entry.external_attr = 0x20
                archive.writestr(entry, data, compresslevel=compression)
        current = digest(new)
    runtime = identity.hexdigest()
    previous = legacy_archives.get(runtime, '-')
    (output / 'sdk.identity').write_text(f'{current} {runtime} {previous}', encoding='ascii')
    (output / 'sdk.sha256').write_text(current, encoding='ascii')
    print('DSH SDK archive', out.stat().st_size, current)
    print('Runtime files', len(archive.filelist), runtime, 'previous', previous)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--installed', type=Path, help='Reuse the isolated developer npm install')
    args = parser.parse_args()
    if args.installed:
        return build(args.installed)
    with tempfile.TemporaryDirectory(prefix='anjian-sdk-') as tmp:
        for name in ['package.json', 'package-lock.json']:
            shutil.copy(src / name, tmp)
        subprocess.run([shutil.which('npm.cmd'), 'ci', '--ignore-scripts', '--no-audit',
                        '--no-fund', '--include=optional'], cwd=tmp, check=True)
        build(Path(tmp))


if __name__ == '__main__':
    main()
