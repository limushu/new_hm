"""Offline Windows runtime regression tests. No npm, network or real user files."""
from hashlib import sha256
from pathlib import Path
import runpy
import tempfile
import unittest
from zipfile import ZipFile

builder = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'scripts/prepare-dsh-runtime.py'))


class RuntimePayload(unittest.TestCase):
    def test_preserves_runtime_resources_and_binds_compatibility_to_inputs(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            kept = [
                'LICENSE', 'THIRD_PARTY_NOTICES.md', 'package.json', 'package-lock.json',
                'node_modules/demo/lib/index.js', 'node_modules/demo/src/feature.ts',
                'node_modules/demo/skills/save/SKILL.md', 'node_modules/demo/templates/a.d.ts',
                'node_modules/demo/tools/bin.node', 'node_modules/demo/office.exe',
                'node_modules/demo/data.map', 'node_modules/demo/中文/末段.txt',
            ]
            excluded = [
                'node_modules/demo/lib/index.js.map', 'node_modules/demo/lib/index.d.ts',
                'node_modules/demo/lib/main.mjs.map', 'node_modules/demo/lib/main.d.mts.map',
                'node_modules/demo/lib/main.d.cts', 'node_modules/.bin/demo.cmd',
                'node_modules/.package-lock.json',
            ]
            for name in kept + excluded:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(name.encode() + b'\0\xffEOF')

            def package(compression=6, legacy='-'):
                builder['package'](root, root, root, compression)
                with ZipFile(root / 'sdk.zip') as payload:
                    self.assertCountEqual(payload.namelist(), kept)
                    for name in kept:
                        self.assertEqual(payload.read(name), (root / name).read_bytes())
                current, runtime, previous = (root / 'sdk.identity').read_text().split()
                self.assertEqual(current, sha256((root / 'sdk.zip').read_bytes()).hexdigest())
                self.assertEqual(current, (root / 'sdk.sha256').read_text())
                self.assertEqual(previous, legacy)
                return current, runtime

            original = package()
            self.assertEqual(original, package())
            recompressed = package(compression=0)
            self.assertNotEqual(original[0], recompressed[0])
            self.assertEqual(original[1], recompressed[1])
            (root / excluded[0]).write_bytes(b'new compiler map')
            (root / 'node_modules/.package-lock.json').write_bytes(b'new npm cache')
            self.assertEqual(original, package())
            # A legacy marker applies only to the exact known file contents.
            marker = '1' * 64
            identities = builder['legacy_archives']
            identities[original[1]] = marker
            self.addCleanup(identities.pop, original[1])
            self.assertEqual(original, package(legacy=marker))
            script = root / 'node_modules/demo/lib/index.js'
            script.write_bytes(b'a' * script.stat().st_size)
            changed_runtime = package()
            self.assertNotEqual(original[0], changed_runtime[0])
            self.assertNotEqual(original[1], changed_runtime[1])


if __name__ == '__main__':
    unittest.main()
